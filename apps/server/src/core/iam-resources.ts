import type { Permission } from "./iam-policy.ts";
import type { ParsedRequest, ScopedStore } from "./types.ts";
import { bucketKeyFromPath } from "./s3-path.ts";

const s3Actions = new Map(
  Object.entries({
    ListBuckets: "ListAllMyBuckets",
    ListObjects: "ListBucket",
    ListObjectsV2: "ListBucket",
    HeadBucket: "ListBucket",
    HeadObject: "GetObject",
    ListObjectVersions: "ListBucketVersions",
    CopyObject: "PutObject",
    CreateMultipartUpload: "PutObject",
    UploadPart: "PutObject",
    UploadPartCopy: "PutObject",
    CompleteMultipartUpload: "PutObject",
    ListParts: "ListMultipartUploadParts",
  }),
);

function s3Permissions(
  store: ScopedStore,
  req: ParsedRequest,
  op: string,
  input: Record<string, unknown>,
) {
  const { bucket, key } = bucketKeyFromPath(req.path);
  function permission(
    action: string,
    bucket?: string,
    key?: string,
  ): Permission {
    return {
      action: "s3:" + action,
      resource: bucket
        ? `arn:aws:s3:::${bucket}${key === undefined ? "" : "/" + key}`
        : "*",
      policy: bucket
        ? store.get<{ policy?: string }>(bucket)?.policy
        : undefined,
    };
  }
  if (op === "DeleteObjects") {
    const objects = (input.Delete as { Objects?: { Key: string }[] })?.Objects;
    return objects?.map((o) => permission("DeleteObject", bucket, o.Key)) ?? [];
  }
  const permissions = [permission(s3Actions.get(op) ?? op, bucket, key)];
  if (op === "CopyObject" || op === "UploadPartCopy") {
    const source = bucketKeyFromPath(String(input.CopySource).split("?")[0]);
    permissions.push(permission("GetObject", source.bucket, source.key));
  }
  return permissions;
}

// Match the same complete statements as the DynamoDB handler.
function partiQLTarget(statement: string) {
  const match =
    /^(SELECT)\s+.*?\s+FROM\s+"?([^"\s]+)"?(?:\s+WHERE\s+.+)?$/is.exec(
      statement.trim(),
    ) ??
    /^(INSERT)\s+INTO\s+"?([^"\s]+)/i.exec(statement.trim()) ??
    /^(UPDATE)\s+"?([^"\s]+)/i.exec(statement.trim()) ??
    /^(DELETE)\s+FROM\s+"?([^"\s]+)/i.exec(statement.trim());
  if (!match) return;
  const verb = match[1].toLowerCase();
  return {
    action: "PartiQL" + verb[0].toUpperCase() + verb.slice(1),
    name: match[2],
  };
}

export function requiredPermissions(
  store: ScopedStore,
  req: ParsedRequest,
  op: string,
  input: Record<string, unknown>,
): Permission[] {
  const { service, account, region } = store.scope;
  const action = service + ":" + op;
  const prefix = `arn:aws:${service}:${region}:${account}:`;
  switch (service) {
    case "s3":
      return s3Permissions(store, req, op, input);
    case "iam": {
      for (const kind of ["User", "Group", "Role", "InstanceProfile"]) {
        const name = input[kind + "Name"];
        if (typeof name !== "string") continue;
        const resource =
          store.get<{ Arn: string }>(kind.toLowerCase() + "/" + name)?.Arn ??
          `arn:aws:iam::${account}:${kind === "InstanceProfile" ? "instance-profile" : kind.toLowerCase()}${input.Path ?? "/"}${name}`;
        return [{ action, resource }];
      }
      if (typeof input.PolicyArn === "string")
        return [{ action, resource: input.PolicyArn }];
      break;
    }
    case "dynamodb": {
      // Handlers accept a name or an ARN and always use the local table.
      const table = (name: string, tableAction = op) => {
        const resource = prefix + "table/" + name.replace(/^.*?:table\//, "");
        return {
          action: "dynamodb:" + tableAction,
          resource,
          policy: store.get<{ Policy: string }>("resource-policy:" + resource)
            ?.Policy,
        };
      };
      const permissions: Permission[] = [];
      for (const field of [
        "TableName",
        "TableArn",
        "SourceTableName",
        "ResourceArn",
      ]) {
        const name = input[field];
        if (typeof name === "string") permissions.push(table(name));
      }
      if (input.RequestItems)
        permissions.push(
          ...Object.keys(input.RequestItems).map((name) => table(name)),
        );
      if (Array.isArray(input.TransactItems)) {
        for (const item of input.TransactItems)
          for (const [kind, value] of Object.entries(
            item as Record<string, { TableName: string }>,
          ))
            permissions.push(
              table(
                value.TableName,
                kind === "ConditionCheck"
                  ? "ConditionCheckItem"
                  : kind + "Item",
              ),
            );
      }
      for (const { Statement } of [
        input,
        ...((input.Statements ?? input.TransactStatements ?? []) as Record<
          string,
          unknown
        >[]),
      ]) {
        const target =
          typeof Statement === "string" && partiQLTarget(Statement);
        if (target) permissions.push(table(target.name, target.action));
      }
      if (permissions.length) return permissions;
      break;
    }
    case "sns":
    case "sqs": {
      const topic = service === "sns";
      const name = topic
        ? String(input.TopicArn ?? input.TargetArn ?? input.Name ?? "")
            .split(":")
            .at(-1)
        : String(input.QueueUrl ?? input.QueueName ?? "")
            .replace(/\/+$/, "")
            .split("/")
            .at(-1);
      if (name)
        return [
          {
            action,
            resource: prefix + name,
            policy: store.get<{ Attributes: Record<string, string> }>(
              (topic ? "topic/" : "") + name,
            )?.Attributes?.Policy,
          },
        ];
      break;
    }
    case "secretsmanager": {
      type Secret = { ARN: string; ResourcePolicy?: string };
      const id = String(input.SecretId ?? "");
      const secret =
        store.get<Secret>(id) ??
        store.list<Secret>().find((e) => e.value.ARN === id)?.value;
      if (secret)
        return [
          { action, resource: secret.ARN, policy: secret.ResourcePolicy },
        ];
      break;
    }
    case "kms": {
      const id = String(input.KeyId ?? "")
        .split(":key/")
        .at(-1)!;
      const target = id.startsWith("alias/")
        ? store.get<{ TargetKeyId: string }>("alias:" + id)?.TargetKeyId
        : id;
      const key = target
        ? store.get<{ Arn: string; Policy?: string }>(target)
        : undefined;
      if (key) return [{ action, resource: key.Arn, policy: key.Policy }];
      break;
    }
    case "ssm": {
      if (!op.includes("Parameter")) break;
      const parameter = (name: string) => ({
        action,
        resource: prefix + "parameter/" + name.replace(/^\//, ""),
      });
      if (typeof input.Path === "string")
        return [parameter(input.Path.replace(/\/$/, ""))];
      const names = Array.isArray(input.Names) ? input.Names : [input.Name];
      const permissions = names
        .filter((name) => typeof name === "string")
        // A version or label selector is not part of the parameter ARN.
        .map((name) => parameter(name.replace(/:[^:]+$/, "")));
      if (permissions.length) return permissions;
      break;
    }
    case "lambda":
      if (typeof input.FunctionName === "string") {
        // Use the segment that the Lambda handler resolves.
        const name = input.FunctionName.split(":").at(-1)!;
        return [
          {
            action: op === "Invoke" ? "lambda:InvokeFunction" : action,
            resource: prefix + "function:" + name,
            policy: JSON.stringify(store.get("policy:" + name)),
          },
        ];
      }
      break;
    case "sts":
      if (typeof input.RoleArn === "string")
        return [{ action, resource: input.RoleArn }];
  }
  return [{ action, resource: "*" }];
}
