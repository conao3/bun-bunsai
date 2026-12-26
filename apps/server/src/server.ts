import { authenticate } from "./core/sigv4.ts";
import { permitted } from "./core/iam-policy.ts";
import { awsError } from "./core/errors.ts";
import { dispatch } from "./core/framework.ts";
import { serializeError } from "./core/protocol.ts";
import { isAwsRequest } from "./core/is-aws-request.ts";
import { createRequestLog, recordLog } from "./core/log.ts";
import {
  buildParsedRequest,
  isUnsignedStsRequest,
  routeRequest,
} from "./core/router.ts";
import { readFileSync } from "node:fs";
import { seedIam } from "./services/iam.ts";
import { createStateStore, scopedStore } from "./core/state.ts";
import { recordManagementEvent } from "./services/cloudtrail.ts";
import type { Protocol } from "./core/types.ts";
import { createSnapshotRegistry, handleManagement } from "./management/api.ts";
import { findService } from "./services/index.ts";
import s3, { virtualHostBucket } from "./services/s3.ts";
import { handleCognitoDiscovery } from "./services/cognito-idp.ts";
import { handleExecuteApi } from "./services/apigateway.ts";
import serverPkg from "../package.json" with { type: "json" };

const bodyTextForLog = (body: string | Uint8Array): string => {
  if (typeof body === "string") return body;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return `(binary ${body.byteLength} bytes)`;
  }
};

const headersToRecord = (headers: Headers): Record<string, string> => {
  const obj: Record<string, string> = {};
  headers.forEach((value, key) => {
    obj[key] = value;
  });
  return obj;
};

const allowsManagementOrigin = (req: Request, url: URL): boolean => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  const value = req.headers.get("origin");
  if (value === null) return true;
  if (!/^https?:\/\/[^/?#@\\,\s]+$/i.test(value)) return false;
  const origin = URL.parse(value);
  if (!origin) return false;
  if (["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
    return true;

  const host = req.headers.get("host") ?? url.host;
  const forwarded = req.headers.get("x-forwarded-host")?.split(",")[0].trim();
  return [host, forwarded].some(
    (candidate) =>
      candidate &&
      URL.parse(`${origin.protocol}//${candidate}`)?.host === origin.host,
  );
};

const dashboardScreens = [
  "overview",
  "log",
  "resources",
  "snapshots",
  "settings",
] as const;

const dashboardPath = (url: URL): string =>
  dashboardScreens.some((screen) => screen === url.pathname.split("/")[1])
    ? `/__dashboard${url.pathname}${url.search}`
    : "/__dashboard/";

export function createBunsaiApp(options?: {
  gatewayPort?: number | (() => number);
}) {
  const store = createStateStore();
  if (Bun.env.BUNSAI_ENFORCE_IAM === "1" && Bun.env.BUNSAI_IAM_SEED) {
    seedIam(
      scopedStore(store, {
        account: "000000000000",
        region: "us-east-1",
        service: "iam",
      }),
      JSON.parse(readFileSync(Bun.env.BUNSAI_IAM_SEED, "utf8")),
    );
  }
  const log = createRequestLog();
  const snapshots = createSnapshotRegistry();
  const startedAt = Date.now();
  const version = (serverPkg as { version?: string }).version ?? "0.0.0";
  const gatewayPort = options?.gatewayPort ?? 4566;

  const gatewayFetch = async (req: Request): Promise<Response> => {
    const start = performance.now();
    const requestId = crypto.randomUUID();
    const url = new URL(req.url);
    const discovery = await handleCognitoDiscovery(req, url);
    if (discovery !== undefined) return discovery;
    const route = routeRequest(req, url);
    const enforce = Bun.env.BUNSAI_ENFORCE_IAM === "1";
    const signedBody = enforce
      ? new Uint8Array(
          await (
            route.service === "execute-api" ? req.clone() : req
          ).arrayBuffer(),
        )
      : undefined;
    const identity = signedBody
      ? authenticate(req, url, signedBody, route, store)
      : undefined;
    if (enforce && !identity) {
      const service = route.service
        ? findService(route.service, url.pathname, route.target)
        : undefined;
      const protocol =
        service?.resolveProtocol?.({
          headers: req.headers,
          target: route.target,
          path: url.pathname,
        }) ??
        service?.protocol ??
        "json";
      const error = serializeError(
        protocol,
        awsError(
          "AccessDeniedException",
          "The security token or request signature is invalid or expired.",
          403,
        ),
        { requestId, xmlRoot: service?.xmlErrorRoot },
      );
      return new Response(error.body, {
        status: 403,
        headers: {
          "content-type": error.contentType,
          "x-amzn-requestid": requestId,
          ...error.headers,
        },
      });
    }
    if (route.service === "execute-api") {
      if (identity) {
        const api = (req.headers.get("host") ?? url.hostname).split(".")[0];
        const [stage, ...path] = url.pathname.split("/").filter(Boolean);
        const resource = `arn:aws:execute-api:${route.region}:${route.account}:${api}/${stage}/${req.method}/${path.join("/")}`;
        if (!permitted(identity, [{ action: "execute-api:Invoke", resource }]))
          return Response.json(
            { __type: "AccessDeniedException", message: "Access denied" },
            { status: 403 },
          );
      }
      const executeApiResp = await handleExecuteApi(
        req,
        url,
        store,
        route.account,
        route.region,
      );
      if (executeApiResp !== undefined) return executeApiResp;
    }

    const bodyBytes = signedBody ?? new Uint8Array(await req.arrayBuffer());
    if (
      !identity &&
      route.service !== "sts" &&
      isUnsignedStsRequest(req, url, bodyBytes)
    )
      route.service = "sts";
    const service =
      route.service === undefined
        ? undefined
        : findService(route.service, url.pathname, route.target);

    if (route.service === undefined || service === undefined) {
      const protocol: Protocol = "json";
      const error = {
        __awsError: true as const,
        code: "UnknownService",
        message: `Service '${route.service ?? "?"}' is not emulated by bunsai`,
        statusCode: 400,
      };
      const serialized = serializeError(protocol, error, { requestId });
      const unknownRespHeaders = {
        "content-type": serialized.contentType,
        "x-amzn-requestid": requestId,
        ...(route.service === "s3" ? { "x-amz-request-id": requestId } : {}),
      };
      recordLog(log, {
        service: route.service ?? "unknown",
        operation: route.target ?? "unknown",
        statusCode: error.statusCode,
        latencyMs: performance.now() - start,
        account: route.account,
        region: route.region,
        protocol: "unknown",
        method: req.method,
        path: url.pathname,
        requestBodyText: bodyTextForLog(bodyBytes),
        responseBodyText: bodyTextForLog(serialized.body),
        requestHeaders: headersToRecord(req.headers),
        responseHeaders: unknownRespHeaders,
        contentType: serialized.contentType,
      });
      return new Response(serialized.body, {
        status: error.statusCode,
        headers: {
          "content-type": serialized.contentType,
          "x-amzn-RequestId": requestId,
          ...(route.service === "s3" ? { "x-amz-request-id": requestId } : {}),
        },
      });
    }

    const protocol =
      service.resolveProtocol?.({
        headers: req.headers,
        target: route.target,
        path: url.pathname,
      }) ?? service.protocol;

    if (route.presignedExpired) {
      const error = {
        __awsError: true as const,
        code: "AccessDenied",
        message: "Request has expired",
        statusCode: 403,
      };
      const serialized = serializeError(protocol, error, { requestId });
      const expiredRespHeaders = {
        "content-type": serialized.contentType,
        "x-amzn-requestid": requestId,
        ...(route.service === "s3" ? { "x-amz-request-id": requestId } : {}),
      };
      recordLog(log, {
        service: route.service,
        operation: route.target ?? "unknown",
        statusCode: error.statusCode,
        latencyMs: performance.now() - start,
        account: route.account,
        region: route.region,
        protocol,
        method: req.method,
        path: url.pathname,
        requestBodyText: bodyTextForLog(bodyBytes),
        responseBodyText: bodyTextForLog(serialized.body),
        requestHeaders: headersToRecord(req.headers),
        responseHeaders: expiredRespHeaders,
        contentType: serialized.contentType,
      });
      return new Response(serialized.body, {
        status: error.statusCode,
        headers: {
          "content-type": serialized.contentType,
          "x-amzn-RequestId": requestId,
          ...(route.service === "s3" ? { "x-amz-request-id": requestId } : {}),
        },
      });
    }

    if (service === s3) {
      const bucket = virtualHostBucket(req.headers.get("host"));
      if (bucket !== undefined) {
        url.pathname = `/${bucket}${url.pathname === "/" ? "" : url.pathname}`;
      }
    }

    const parsed = buildParsedRequest(req, url, bodyBytes, route, protocol);
    const result = await dispatch(service, parsed, store, requestId, identity);
    if (
      result.service !== "cloudtrail" ||
      result.operation !== "LookupEvents"
    ) {
      const accessKeyId =
        req.headers.get("authorization")?.match(/Credential=([^/]+)\//)?.[1] ??
        "test";
      recordManagementEvent(
        store,
        route.account,
        route.region,
        result.service,
        result.operation,
        accessKeyId,
        bodyTextForLog(bodyBytes),
      );
    }
    const responseHeaders = new Headers({ "content-type": result.contentType });
    responseHeaders.set("x-amzn-RequestId", requestId);
    if (result.service === "s3")
      responseHeaders.set("x-amz-request-id", requestId);
    for (const [name, value] of Object.entries(result.headers ?? {}))
      responseHeaders.set(name, value);
    recordLog(log, {
      service: result.service,
      operation: result.operation,
      statusCode: result.statusCode,
      latencyMs: performance.now() - start,
      account: route.account,
      region: route.region,
      protocol,
      method: req.method,
      path: url.pathname,
      requestBodyText: bodyTextForLog(bodyBytes),
      responseBodyText: bodyTextForLog(result.body),
      requestHeaders: headersToRecord(req.headers),
      responseHeaders: headersToRecord(responseHeaders),
      contentType: result.contentType,
    });
    return new Response(result.body, {
      status: result.statusCode,
      headers: responseHeaders,
    });
  };

  const managementFetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (!allowsManagementOrigin(req, url))
      return new Response("Forbidden", { status: 403 });
    const managed = await handleManagement(req, url, {
      store,
      log,
      snapshots,
      startedAt,
      version,
      gatewayPort:
        typeof gatewayPort === "function" ? gatewayPort() : gatewayPort,
    });
    return managed ?? new Response("not found", { status: 404 });
  };

  const unifiedFetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/__bunsai/")) return managementFetch(req);
    if (isAwsRequest(req, url)) return gatewayFetch(req);
    return Response.redirect(`${url.origin}${dashboardPath(url)}`, 302);
  };

  return { unifiedFetch, store, log };
}

export function createBunsaiServers(options: {
  port: number;
  hostname?: string;
  dashboard?: import("bun").HTMLBundle;
  hmr?: boolean;
}) {
  const app = createBunsaiApp({
    gatewayPort: () => server.port ?? options.port,
  });
  const hostname = options.hostname || "127.0.0.1";
  const development = options.hmr ? { hmr: true } : false;

  const server: Bun.Server<undefined> =
    options.dashboard === undefined
      ? Bun.serve({
          port: options.port,
          hostname,
          idleTimeout: 0,
          development,
          fetch: app.unifiedFetch,
        })
      : Bun.serve({
          port: options.port,
          hostname,
          idleTimeout: 0,
          development,
          routes: { "/__dashboard/*": options.dashboard },
          fetch: app.unifiedFetch,
        });

  return { server, store: app.store, log: app.log };
}
