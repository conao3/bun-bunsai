import {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  PutResourcePolicyCommand,
  DeleteTableCommand,
  DescribeContinuousBackupsCommand,
  ExecuteStatementCommand,
  BatchExecuteStatementCommand,
  ExecuteTransactionCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import {
  SSMClient,
  PutParameterCommand,
  GetParameterCommand,
  GetParametersCommand,
  GetParametersByPathCommand,
  DeleteParametersCommand,
} from "@aws-sdk/client-ssm";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  IAMClient,
  CreateUserCommand,
  CreateAccessKeyCommand,
  UpdateAccessKeyCommand,
  PutUserPolicyCommand,
  CreateGroupCommand,
  AddUserToGroupCommand,
  CreatePolicyCommand,
  AttachGroupPolicyCommand,
  CreatePolicyVersionCommand,
  ListUsersCommand,
} from "@aws-sdk/client-iam";
import {
  S3Client,
  CreateBucketCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  GetObjectCommand,
  ListBucketsCommand,
} from "@aws-sdk/client-s3";
import { LambdaClient, GetFunctionCommand } from "@aws-sdk/client-lambda";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { startApp } from "./harness.ts";

const original = Bun.env.BUNSAI_ENFORCE_IAM;
beforeEach(() => {
  delete Bun.env.BUNSAI_ENFORCE_IAM;
});
afterEach(() => {
  if (original === undefined) delete Bun.env.BUNSAI_ENFORCE_IAM;
  else Bun.env.BUNSAI_ENFORCE_IAM = original;
});

const UserName = "alice";
const Bucket = "documents";
const Key = "public/a b+!.txt";
const Resource = "arn:aws:s3:::documents/public/*";
const grant = { Effect: "Allow", Action: "*", Resource: "*" };
const doc = (Statement: unknown) =>
  JSON.stringify({ Version: "2012-10-17", Statement });
const denied = {
  name: "AccessDeniedException",
  $metadata: { httpStatusCode: 403 },
};

async function setup(statement?: unknown) {
  const app = startApp();
  const config = {
    region: "us-east-1",
    endpoint: app.endpoint,
    requestHandler: app.requestHandler,
    forcePathStyle: true,
  };
  const admin = new IAMClient({
    ...config,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  const { User } = await admin.send(new CreateUserCommand({ UserName }));
  const { AccessKey } = await admin.send(
    new CreateAccessKeyCommand({ UserName }),
  );
  const credentials = {
    accessKeyId: AccessKey!.AccessKeyId!,
    secretAccessKey: AccessKey!.SecretAccessKey!,
  };
  if (statement)
    await admin.send(
      new PutUserPolicyCommand({
        UserName,
        PolicyName: "permissions",
        PolicyDocument: doc(statement),
      }),
    );
  const iam = new IAMClient({ ...config, credentials });
  const s3 = new S3Client({ ...config, credentials });
  return { app, config, admin, iam, s3, credentials, arn: User!.Arn! };
}

test("default accepts arbitrary credentials and ignores explicit denies", async () => {
  const { s3, admin } = await setup({ ...grant, Effect: "Deny" });
  expect((await s3.send(new ListBucketsCommand({}))).Buckets).toEqual([]);
  expect((await admin.send(new ListUsersCommand({}))).Users).toHaveLength(1);
});

test("signed query requests require active keys, matching secrets and a grant", async () => {
  const { app, config, iam, admin, credentials } = await setup({
    ...grant,
    Action: ["iam:ListUse?s", "iam:UpdateAccessKey"],
  });
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  const list = new ListUsersCommand({});
  expect((await iam.send(list)).Users).toHaveLength(1);
  await expect(admin.send(list)).rejects.toMatchObject(denied);
  const wrong = new IAMClient({
    ...config,
    credentials: { ...credentials, secretAccessKey: "invalid" },
  });
  await expect(wrong.send(list)).rejects.toMatchObject(denied);
  const unsigned = await app.gwFetch(app.endpoint, {
    method: "POST",
    headers: { "x-amz-target": "DynamoDB_20120810.ListTables" },
    body: "{}",
  });
  expect(unsigned.status).toBe(403);
  expect(await unsigned.text()).toContain("AccessDeniedException");
  await iam.send(
    new UpdateAccessKeyCommand({
      UserName,
      AccessKeyId: credentials.accessKeyId,
      Status: "Inactive",
    }),
  );
  await expect(iam.send(list)).rejects.toMatchObject(denied);
});

test("managed group policies use the current default version and explicit deny wins", async () => {
  const { admin, iam } = await setup();
  const GroupName = "readers";
  await admin.send(new CreateGroupCommand({ GroupName }));
  await admin.send(new AddUserToGroupCommand({ GroupName, UserName }));
  const { Policy } = await admin.send(
    new CreatePolicyCommand({
      PolicyName: "read",
      PolicyDocument: doc({ ...grant, Action: "IAM:List*" }),
    }),
  );
  const PolicyArn = Policy!.Arn!;
  await admin.send(new AttachGroupPolicyCommand({ GroupName, PolicyArn }));
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  expect((await iam.send(new ListUsersCommand({}))).Users).toHaveLength(1);
  delete Bun.env.BUNSAI_ENFORCE_IAM;
  await admin.send(
    new CreatePolicyVersionCommand({
      PolicyArn,
      SetAsDefault: true,
      PolicyDocument: doc([
        { ...grant, Effect: "Deny", Action: "iam:ListUsers" },
        grant,
      ]),
    }),
  );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  await expect(iam.send(new ListUsersCommand({}))).rejects.toMatchObject(
    denied,
  );
});

test("S3 checks the signed payload and case-sensitive resource wildcards", async () => {
  const { s3, config, credentials } = await setup({
    ...grant,
    Action: "S3:pUt*",
    Resource,
  });
  await s3.send(new CreateBucketCommand({ Bucket }));
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  const put = (Key: string) =>
    new PutObjectCommand({ Bucket, Key, Body: "original" });
  await s3.send(put(Key));
  await expect(s3.send(put("Public/a"))).rejects.toMatchObject(denied);
  const tampered = new S3Client({
    ...config,
    credentials,
    requestHandler: {
      ...config.requestHandler,
      handle: (r: Parameters<typeof config.requestHandler.handle>[0]) =>
        config.requestHandler.handle({ ...r, body: "modified" }),
    },
  });
  await expect(tampered.send(put(Key))).rejects.toMatchObject(denied);
});

test("bucket grants match principals and presigned URLs bind path, query and expiration", async () => {
  const { s3, app, arn } = await setup();
  await s3.send(new CreateBucketCommand({ Bucket }));
  await s3.send(new PutObjectCommand({ Bucket, Key, Body: "hello" }));
  await s3.send(
    new PutBucketPolicyCommand({
      Bucket,
      Policy: doc([
        { ...grant, Principal: { AWS: [arn] }, Action: "s3:Get*", Resource },
        { ...grant, Principal: { AWS: "arn:aws:iam::000000000000:user/bob" } },
      ]),
    }),
  );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  await expect(
    s3.send(new PutObjectCommand({ Bucket, Key, Body: "oops" })),
  ).rejects.toMatchObject(denied);
  const get = new GetObjectCommand({ Bucket, Key });
  const url = await getSignedUrl(s3, get, { expiresIn: 60 });
  expect(await (await app.gwFetch(url)).text()).toBe("hello");
  const expired = await getSignedUrl(s3, get, {
    expiresIn: 1,
    signingDate: new Date(Date.now() - 60000),
  });
  for (const invalid of [
    expired,
    url + "&extra=value",
    url.replace("public", "private"),
    url + "&X-Amz-Expires=60",
  ]) {
    expect((await app.gwFetch(invalid)).status).toBe(403);
  }
});

test("bucket deny overrides identity allow and identity deny overrides bucket allow", async () => {
  const { s3 } = await setup([
    grant,
    { Effect: "Deny", Action: "s3:GetObject", Resource },
  ]);
  await s3.send(new CreateBucketCommand({ Bucket }));
  await s3.send(
    new PutBucketPolicyCommand({
      Bucket,
      Policy: doc([
        { ...grant, Principal: "*" },
        { Effect: "Deny", Principal: "*", Resource, Action: "s3:PutObject" },
      ]),
    }),
  );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  await expect(
    s3.send(new PutObjectCommand({ Bucket, Key, Body: "denied" })),
  ).rejects.toMatchObject(denied);
  await expect(
    s3.send(new GetObjectCommand({ Bucket, Key })),
  ).rejects.toMatchObject(denied);
});

test("startup seed grants only the configured permissions across regions", async () => {
  const directory = mkdtempSync(tmpdir() + "/bunsai-iam-");
  const originalSeed = Bun.env.BUNSAI_IAM_SEED;
  try {
    const file = directory + "/seed.json";
    const credentials = {
      accessKeyId: "AKIA0000000000000000",
      secretAccessKey: "local-example",
    };
    writeFileSync(
      file,
      JSON.stringify({
        UserName,
        AccessKeyId: credentials.accessKeyId,
        SecretAccessKey: credentials.secretAccessKey,
        PolicyDocument: {
          Statement: { ...grant, Action: "s3:ListAllMyBuckets" },
        },
      }),
    );
    Bun.env.BUNSAI_ENFORCE_IAM = "1";
    Bun.env.BUNSAI_IAM_SEED = file;
    const { endpoint, requestHandler } = startApp();
    const s3 = new S3Client({
      endpoint,
      requestHandler,
      region: "eu-west-1",
      credentials,
      forcePathStyle: true,
    });
    expect((await s3.send(new ListBucketsCommand({}))).Buckets).toEqual([]);
    await expect(
      s3.send(new CreateBucketCommand({ Bucket })),
    ).rejects.toMatchObject(denied);
  } finally {
    if (originalSeed === undefined) delete Bun.env.BUNSAI_IAM_SEED;
    else Bun.env.BUNSAI_IAM_SEED = originalSeed;
    rmSync(directory, { recursive: true });
  }
});

test("DynamoDB table policies apply to signed JSON operations before mutation", async () => {
  const { config, credentials, arn } = await setup();
  const db = new DynamoDBClient({ ...config, credentials });
  const TableName = "orders";
  const { TableDescription } = await db.send(
    new CreateTableCommand({
      TableName,
      AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      BillingMode: "PAY_PER_REQUEST",
    }),
  );
  await db.send(
    new PutResourcePolicyCommand({
      ResourceArn: TableDescription!.TableArn!,
      Policy: doc({
        ...grant,
        Principal: { AWS: arn },
        Action: "dynamodb:Describe*",
        Resource: ["arn:aws:dynamodb:*:000000000000:table/ord*"],
      }),
    }),
  );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  await expect(
    db.send(new DeleteTableCommand({ TableName })),
  ).rejects.toMatchObject(denied);
  expect(
    (await db.send(new DescribeTableCommand({ TableName }))).Table?.TableName,
  ).toBe(TableName);
});

test("DynamoDB denies cover table ARNs, PartiQL and transactions", async () => {
  const table = "arn:aws:dynamodb:us-east-1:000000000000:table/";
  const { config, credentials } = await setup([
    grant,
    { Effect: "Deny", Action: "*", Resource: table + "orders" },
    {
      Effect: "Deny",
      Action: ["dynamodb:PartiQLDelete", "dynamodb:DeleteItem"],
      Resource: table + "notes",
    },
  ]);
  const db = new DynamoDBClient({ ...config, credentials });
  for (const TableName of ["orders", "notes"])
    await db.send(
      new CreateTableCommand({
        TableName,
        AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
        BillingMode: "PAY_PER_REQUEST",
      }),
    );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  const select = (name: string) => ({ Statement: `SELECT * FROM "${name}"` });
  await expect(
    db.send(
      new DescribeContinuousBackupsCommand({ TableName: table + "orders" }),
    ),
  ).rejects.toMatchObject(denied);
  for (const Statement of [
    select("orders").Statement,
    "SELECT id FROM notes FROM orders",
    `INSERT INTO "orders" VALUE {'id': '1'}`,
    `UPDATE "orders" SET a = 1 WHERE id = '1'`,
    `DELETE FROM "orders" WHERE id = '1'`,
    `DELETE FROM "notes" WHERE id = '1'`,
  ])
    await expect(
      db.send(new ExecuteStatementCommand({ Statement })),
    ).rejects.toMatchObject(denied);
  await expect(
    db.send(
      new BatchExecuteStatementCommand({
        Statements: [select("notes"), select("orders")],
      }),
    ),
  ).rejects.toMatchObject(denied);
  await expect(
    db.send(
      new ExecuteTransactionCommand({
        TransactStatements: [select("notes"), select("orders")],
      }),
    ),
  ).rejects.toMatchObject(denied);
  const id = { id: { S: "1" } };
  await db.send(
    new TransactWriteItemsCommand({
      TransactItems: [{ Put: { TableName: "notes", Item: id } }],
    }),
  );
  await expect(
    db.send(
      new TransactWriteItemsCommand({
        TransactItems: [{ Delete: { TableName: "notes", Key: id } }],
      }),
    ),
  ).rejects.toMatchObject(denied);
  expect(
    (await db.send(new ExecuteStatementCommand(select("notes")))).Items,
  ).toEqual([id]);
});

test("SSM denies cover selectors, batches and paths", async () => {
  const { config, credentials } = await setup([
    grant,
    {
      Effect: "Deny",
      Action: "ssm:*",
      Resource: [
        "arn:aws:ssm:*:*:parameter/secret",
        "arn:aws:ssm:*:*:parameter/secret/key",
      ],
    },
  ]);
  const ssm = new SSMClient({ ...config, credentials });
  for (const Name of ["/secret/key", "/public/key"])
    await ssm.send(
      new PutParameterCommand({ Name, Value: "value", Type: "String" }),
    );
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  const Names = ["/public/key", "/secret/key"];
  await expect(
    ssm.send(new GetParameterCommand({ Name: "/secret/key:1" })),
  ).rejects.toMatchObject(denied);
  await expect(
    ssm.send(new GetParametersCommand({ Names })),
  ).rejects.toMatchObject(denied);
  await expect(
    ssm.send(new DeleteParametersCommand({ Names })),
  ).rejects.toMatchObject(denied);
  for (const Path of ["/secret", "/secret/"])
    await expect(
      ssm.send(new GetParametersByPathCommand({ Path })),
    ).rejects.toMatchObject(denied);
  expect(
    (await ssm.send(new GetParametersCommand({ Names: ["/public/key:1"] })))
      .Parameters,
  ).toHaveLength(1);
  expect(
    (await ssm.send(new GetParametersByPathCommand({ Path: "/public" })))
      .Parameters,
  ).toHaveLength(1);
});

test("Lambda denies cover every name form that the handler resolves", async () => {
  const { config, credentials } = await setup([
    grant,
    {
      Effect: "Deny",
      Action: "lambda:*",
      Resource: "arn:aws:lambda:*:*:function:orders",
    },
  ]);
  const lambda = new LambdaClient({ ...config, credentials });
  Bun.env.BUNSAI_ENFORCE_IAM = "1";
  for (const FunctionName of [
    "orders",
    "000000000000:function:orders",
    "arn:aws:lambda:us-east-1:000000000000:function:orders",
    "other:orders",
  ])
    await expect(
      lambda.send(new GetFunctionCommand({ FunctionName })),
    ).rejects.toMatchObject(denied);
});
