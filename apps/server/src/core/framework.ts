import { permitted } from "./iam-policy.ts";
import { requiredPermissions } from "./iam-resources.ts";
import type { Identity } from "./sigv4.ts";
import { awsError } from "./errors.ts";
import { parseInput, serializeError, serializeOutput } from "./protocol.ts";
import { validateInput } from "./codec/validate.ts";
import { scopedStore } from "./state.ts";
import type { StateStore } from "./state.ts";
import {
  errorTraitCode,
  resolveInputShape,
  resolveOperation,
  resolveOutputShape,
} from "./shapes.ts";
import type {
  AwsError,
  LazyServiceModel,
  ParsedRequest,
  ServiceContext,
  ServiceDefinition,
  ServiceModel,
  StructureShape,
} from "./types.ts";

export { awsError };

const isAwsError = (value: unknown): value is AwsError =>
  typeof value === "object" &&
  value !== null &&
  (value as { __awsError?: unknown }).__awsError === true;

const resolveOperationName = (
  service: ServiceDefinition,
  req: ParsedRequest,
  model?: ServiceModel,
): string | undefined => {
  if (service.resolveOperation !== undefined) {
    return service.resolveOperation(req, model);
  }
  if (req.target !== undefined) {
    const parts = req.target.split(".");
    return parts[parts.length - 1];
  }
  if (req.protocol === "query" || req.protocol === "ec2") {
    const input = parseInput(req);
    const action = input["Action"];
    if (typeof action === "string") return action;
  }
  return undefined;
};

export type DispatchResult = {
  service: string;
  operation: string;
  statusCode: number;
  body: string | Uint8Array;
  contentType: string;
  headers?: Record<string, string>;
};

const errorShapeFor = (
  model: ServiceModel,
  operation: string,
  code: string,
): { shape: StructureShape | undefined; wireCode: string } => {
  const op = resolveOperation(model, operation);
  for (const ref of op?.errors ?? []) {
    const shape = model.registry.shapes[ref.shape];
    if (shape === undefined || shape.type !== "structure") continue;
    const trait = errorTraitCode(shape);
    if (ref.shape === code || trait === code)
      return { shape, wireCode: trait ?? ref.shape };
  }
  return { shape: undefined, wireCode: code };
};

const resolveModel = (
  m: ServiceModel | LazyServiceModel | undefined,
): Promise<ServiceModel | undefined> | ServiceModel | undefined => {
  if (m === undefined) return undefined;
  if ((m as LazyServiceModel)._lazy === true)
    return (m as LazyServiceModel).resolve();
  return m as ServiceModel;
};

export const dispatch = async (
  service: ServiceDefinition,
  req: ParsedRequest,
  store: StateStore,
  requestId?: string,
  identity?: Identity,
): Promise<DispatchResult> => {
  const model = await resolveModel(service.model);
  const xmlRoot = service.xmlErrorRoot;
  const fail = (error: AwsError, op: string): DispatchResult => {
    let serialized;
    if (model === undefined) {
      serialized = serializeError(req.protocol, error, {
        requestId,
        xmlRoot,
      });
    } else {
      const err = errorShapeFor(model, op, error.code);
      serialized = serializeError(req.protocol, error, {
        registry: model.registry,
        shape: err.shape,
        code: err.wireCode,
        jsonVersion: model.metadata.jsonVersion,
        requestId,
        xmlRoot,
        ...(error.data !== undefined ? { data: error.data } : {}),
      });
    }
    return {
      service: service.name,
      operation: op,
      statusCode: serialized.statusCode ?? error.statusCode,
      body: serialized.body,
      contentType: serialized.contentType,
      ...(serialized.headers !== undefined
        ? { headers: serialized.headers }
        : {}),
    };
  };

  const failFrom = (caught: unknown, op: string): DispatchResult => {
    if (isAwsError(caught)) return fail(caught, op);
    if (caught instanceof URIError)
      return fail(
        awsError("InvalidURI", "Couldn't parse the specified URI."),
        op,
      );
    const message = caught instanceof Error ? caught.message : String(caught);
    return fail(awsError("InternalFailure", message, 500), op);
  };

  let operation: string | undefined;
  try {
    operation = resolveOperationName(service, req, model);
  } catch (caught) {
    return failFrom(caught, "Unknown");
  }
  if (operation === undefined) {
    return fail(
      awsError("InvalidAction", "Unable to resolve operation", 400),
      "Unknown",
    );
  }

  const handler = Object.hasOwn(service.operations, operation)
    ? service.operations[operation]
    : undefined;
  if (handler === undefined) {
    return fail(
      awsError(
        "InvalidAction",
        `Operation ${operation} is not implemented for ${service.name}`,
        400,
      ),
      operation,
    );
  }

  const ctx: ServiceContext = {
    store: scopedStore(store, {
      account: req.account,
      region: req.region,
      service: service.name,
    }),
    account: req.account,
    region: req.region,
    storeFor: (target: string) =>
      scopedStore(store, {
        account: req.account,
        region: req.region,
        service: target,
      }),
  };

  try {
    const op =
      model === undefined ? undefined : resolveOperation(model, operation);
    const inputShape =
      model === undefined ? undefined : resolveInputShape(model, operation);
    const input =
      model === undefined
        ? parseInput(req)
        : parseInput(req, {
            registry: model.registry,
            shape: inputShape,
            requestUri: op?.http?.requestUri,
          });
    if (
      identity &&
      !permitted(
        identity,
        requiredPermissions(ctx.store, req, operation, input),
      )
    ) {
      return fail(
        awsError(
          "AccessDeniedException",
          `User: ${identity.arn} is not authorized to perform: ${service.name}:${operation}`,
          403,
        ),
        operation,
      );
    }
    const invalid = validateInput(
      req.protocol,
      model?.registry,
      inputShape,
      input,
    );
    if (invalid !== undefined) {
      const mapped = service.mapValidationError?.(invalid) ?? invalid;
      return fail(
        awsError(mapped.code, mapped.message, mapped.statusCode),
        operation,
      );
    }
    const result = await handler(input, ctx, req);
    const serialized =
      model === undefined
        ? serializeOutput(req.protocol, operation, result)
        : serializeOutput(req.protocol, operation, result, {
            registry: model.registry,
            shape: resolveOutputShape(model, operation),
            resultWrapper: op?.output?.resultWrapper,
            xmlNamespace: model.metadata.xmlNamespace,
            outputShapeName: op?.output?.shape,
            jsonVersion: model.metadata.jsonVersion,
          });
    return {
      service: service.name,
      operation,
      statusCode: serialized.statusCode ?? op?.http?.responseCode ?? 200,
      body: serialized.body,
      contentType: serialized.contentType,
      ...(serialized.headers !== undefined
        ? { headers: serialized.headers }
        : {}),
    };
  } catch (caught) {
    return failFrom(caught, operation);
  }
};
