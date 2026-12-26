import { expect, test } from "bun:test";
import { startApp } from "./harness.ts";
import {
  ListTagsForResourceCommand,
  S3Control,
  S3ControlClient,
  TagResourceCommand,
  UntagResourceCommand,
} from "@aws-sdk/client-s3-control";

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;
const accountId = "000000000000";

const client = (): S3ControlClient =>
  new S3ControlClient({ endpoint, region, credentials, requestHandler });

test("S3 Control TagResource/ListTagsForResource/UntagResource roundtrip", async () => {
  const s3c = client();
  const arn = `arn:aws:s3:${region}:${accountId}:accesspoint/bunsai-e2e`;

  const listBefore = await s3c.send(
    new ListTagsForResourceCommand({ AccountId: accountId, ResourceArn: arn }),
  );
  expect(listBefore.Tags ?? []).toEqual([]);

  await s3c.send(
    new TagResourceCommand({
      AccountId: accountId,
      ResourceArn: arn,
      Tags: [
        { Key: "env", Value: "dev" },
        { Key: "team", Value: "platform" },
      ],
    }),
  );

  const listAfter = await s3c.send(
    new ListTagsForResourceCommand({ AccountId: accountId, ResourceArn: arn }),
  );
  const after = (listAfter.Tags ?? [])
    .slice()
    .sort((a, b) => (a.Key ?? "").localeCompare(b.Key ?? ""));
  expect(after).toEqual([
    { Key: "env", Value: "dev" },
    { Key: "team", Value: "platform" },
  ]);

  await s3c.send(
    new UntagResourceCommand({
      AccountId: accountId,
      ResourceArn: arn,
      TagKeys: ["env"],
    }),
  );

  const listFinal = await s3c.send(
    new ListTagsForResourceCommand({ AccountId: accountId, ResourceArn: arn }),
  );
  expect(listFinal.Tags ?? []).toEqual([{ Key: "team", Value: "platform" }]);
});

const api = new S3Control({ endpoint, region, credentials, requestHandler });
const AccountId = accountId;
const RoleArn = `arn:aws:iam::${AccountId}:role/batch`;

test("S3 Control account blocks are isolated, replaceable and removable", async () => {
  const PublicAccessBlockConfiguration = {
    BlockPublicAcls: true,
    IgnorePublicAcls: false,
  };
  await api.putPublicAccessBlock({ AccountId, PublicAccessBlockConfiguration });
  expect(
    (await api.getPublicAccessBlock({ AccountId }))
      .PublicAccessBlockConfiguration,
  ).toMatchObject(PublicAccessBlockConfiguration);
  await expect(
    api.getPublicAccessBlock({ AccountId: "111111111111" }),
  ).rejects.toMatchObject({ name: "NoSuchPublicAccessBlockConfiguration" });
  await api.deletePublicAccessBlock({ AccountId });
  await expect(api.getPublicAccessBlock({ AccountId })).rejects.toMatchObject({
    $metadata: { httpStatusCode: 404 },
  });
});
test("S3 Control access point policy, tags, filtering and pagination", async () => {
  const Bucket = "documents";
  const Name = "constructor";
  const { AccessPointArn } = await api.createAccessPoint({
    AccountId,
    Name,
    Bucket,
    Tags: [{ Key: "__proto__", Value: "safe" }],
  });
  expect((await api.getAccessPoint({ AccountId, Name })).Bucket).toBe(Bucket);
  expect(
    (await api.listTagsForResource({ AccountId, ResourceArn: AccessPointArn! }))
      .Tags,
  ).toEqual([{ Key: "__proto__", Value: "safe" }]);
  await api.createAccessPoint({
    AccountId,
    Bucket,
    Name: "another-point",
    VpcConfiguration: { VpcId: "vpc-12345678" },
  });
  const page = await api.listAccessPoints({ AccountId, Bucket, MaxResults: 1 });
  expect(page.AccessPointList?.[0]?.Name).toBe(Name);
  const next = await api.listAccessPoints({
    AccountId,
    Bucket,
    NextToken: page.NextToken,
  });
  expect(next.AccessPointList?.[0]?.NetworkOrigin).toBe("VPC");
  expect(
    (await api.listAccessPoints({ AccountId, Bucket: "other" }))
      .AccessPointList ?? [],
  ).toHaveLength(0);
  const Policy = JSON.stringify({
    Statement: [{ Effect: "Allow", Principal: "*" }],
  });
  await api.putAccessPointPolicy({ AccountId, Name, Policy });
  expect((await api.getAccessPointPolicy({ AccountId, Name })).Policy).toBe(
    Policy,
  );
  expect(
    (await api.getAccessPointPolicyStatus({ AccountId, Name })).PolicyStatus
      ?.IsPublic,
  ).toBe(true);
  await api.deleteAccessPointPolicy({ AccountId, Name });
  await expect(
    api.getAccessPointPolicy({ AccountId, Name }),
  ).rejects.toMatchObject({ name: "NoSuchAccessPointPolicy" });
  await api.deleteAccessPoint({ AccountId, Name });
  await expect(api.getAccessPoint({ AccountId, Name })).rejects.toMatchObject({
    name: "NoSuchAccessPoint",
  });
});
test("S3 Control jobs honor tokens, priority, status and tags", async () => {
  const input = {
    AccountId,
    RoleArn,
    ClientRequestToken: "test-token",
    Operation: { S3DeleteObjectTagging: {} },
    Report: { Enabled: false },
    Priority: 1,
  };
  const JobId = (await api.createJob(input)).JobId!;
  expect((await api.createJob(input)).JobId).toBe(JobId);
  await api.updateJobPriority({ AccountId, JobId, Priority: 0 });
  await api.updateJobStatus({ AccountId, JobId, RequestedJobStatus: "Ready" });
  expect((await api.describeJob({ AccountId, JobId })).Job).toMatchObject({
    Status: "Ready",
    Priority: 0,
  });
  expect((await api.listJobs({ AccountId })).Jobs?.[0]?.Operation).toBe(
    "S3DeleteObjectTagging",
  );
  const Tags = [{ Key: "env", Value: "test" }];
  await api.putJobTagging({ AccountId, JobId, Tags });
  expect((await api.getJobTagging({ AccountId, JobId })).Tags).toEqual(Tags);
  await api.deleteJobTagging({ AccountId, JobId });
  expect(
    (await api.getJobTagging({ AccountId, JobId })).Tags ?? [],
  ).toHaveLength(0);
  for (const Priority of [-1, 2147483648]) {
    await expect(
      api.updateJobPriority({ AccountId, JobId, Priority }),
    ).rejects.toMatchObject({ name: "InvalidParameterValue" });
  }
  expect((await api.describeJob({ AccountId, JobId })).Job?.Priority).toBe(0);
});
test("S3 Control access grants enforce dependencies and grant scope", async () => {
  await api.createAccessGrantsInstance({ AccountId });
  const { AccessGrantsLocationId } = await api.createAccessGrantsLocation({
    AccountId,
    LocationScope: "s3://documents/*",
    IAMRoleArn: RoleArn,
  });
  const grant = await api.createAccessGrant({
    AccountId,
    AccessGrantsLocationId: AccessGrantsLocationId!,
    Grantee: { GranteeType: "IAM", GranteeIdentifier: RoleArn },
    Permission: "READ",
    AccessGrantsLocationConfiguration: { S3SubPrefix: "reports/*" },
  });
  expect(grant.GrantScope).toBe("s3://documents/reports/*");
  const access = await api.getDataAccess({
    AccountId,
    Target: "s3://documents/reports/file",
    Permission: "READ",
  });
  expect(access.MatchedGrantTarget).toBe(grant.GrantScope);
  await expect(
    api.getDataAccess({
      AccountId,
      Target: "s3://other/file",
      Permission: "READ",
    }),
  ).rejects.toMatchObject({ name: "AccessDenied" });
  await expect(
    api.deleteAccessGrantsLocation({
      AccountId,
      AccessGrantsLocationId: AccessGrantsLocationId!,
    }),
  ).rejects.toMatchObject({ $metadata: { httpStatusCode: 409 } });
  await api.deleteAccessGrant({
    AccountId,
    AccessGrantId: grant.AccessGrantId!,
  });
  await api.deleteAccessGrantsLocation({
    AccountId,
    AccessGrantsLocationId: AccessGrantsLocationId!,
  });
  await api.deleteAccessGrantsInstance({ AccountId });
});
test("S3 Control multi-region operations bind greedy names before route suffixes", async () => {
  const Name = "regional-test";
  const Bucket = "regional-bucket";
  const { RequestTokenARN } = await api.createMultiRegionAccessPoint({
    AccountId,
    ClientToken: "create-token",
    Details: { Name, Regions: [{ Bucket }] },
  });
  const result = await api.describeMultiRegionAccessPointOperation({
    AccountId,
    RequestTokenARN: RequestTokenARN!,
  });
  expect(result.AsyncOperation?.RequestStatus).toBe("SUCCEEDED");
  expect(
    (await api.getMultiRegionAccessPoint({ AccountId, Name })).AccessPoint
      ?.Status,
  ).toBe("READY");
  await api.submitMultiRegionAccessPointRoutes({
    AccountId,
    Mrap: Name,
    RouteUpdates: [{ Bucket, TrafficDialPercentage: 0 }],
  });
  expect(
    (await api.getMultiRegionAccessPointRoutes({ AccountId, Mrap: Name }))
      .Routes?.[0]?.TrafficDialPercentage,
  ).toBe(0);
  await api.deleteMultiRegionAccessPoint({
    AccountId,
    ClientToken: "delete-token",
    Details: { Name },
  });
});
test("S3 Control returns XML errors for invalid labels, headers, queries and missing bodies", async () => {
  const { gwFetch } = startApp();
  for (const [path, account, code] of [
    ["accesspoint/ab", AccountId, "InvalidParameterValue"],
    ["accesspoint/abc", "not-an-account", "InvalidParameterValue"],
    ["accesspoint?maxResults=1001", AccountId, "InvalidParameterValue"],
    ["configuration/publicAccessBlock", AccountId, "MissingParameter"],
  ]) {
    const res = await gwFetch("http://s3.test/v20180820/" + path, {
      method: path.includes("?") ? "GET" : "PUT",
      headers: { "x-amz-account-id": account },
      body: path.startsWith("accesspoint/")
        ? "<CreateAccessPointRequest><Bucket>documents</Bucket></CreateAccessPointRequest>"
        : undefined,
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(`<Code>${code}</Code>`);
  }
});

test("S3 Control storage lens configuration, group and tag lifecycle", async () => {
  const ConfigId = "daily";
  const StorageLensConfiguration = {
    Id: ConfigId,
    IsEnabled: true,
    AccountLevel: { BucketLevel: {} },
  };
  await api.putStorageLensConfiguration({
    AccountId,
    ConfigId,
    StorageLensConfiguration,
  });
  expect(
    (await api.getStorageLensConfiguration({ AccountId, ConfigId }))
      .StorageLensConfiguration?.IsEnabled,
  ).toBe(true);
  expect(
    (await api.listStorageLensConfigurations({ AccountId }))
      .StorageLensConfigurationList?.[0]?.Id,
  ).toBe(ConfigId);
  const Tags = [{ Key: "env", Value: "test" }];
  await api.putStorageLensConfigurationTagging({ AccountId, ConfigId, Tags });
  expect(
    (await api.getStorageLensConfigurationTagging({ AccountId, ConfigId }))
      .Tags,
  ).toEqual(Tags);
  await api.deleteStorageLensConfiguration({ AccountId, ConfigId });
  const Name = "logs";
  const StorageLensGroup = { Name, Filter: { MatchAnyPrefix: ["logs/"] } };
  await api.createStorageLensGroup({ AccountId, StorageLensGroup });
  expect(
    (await api.getStorageLensGroup({ AccountId, Name })).StorageLensGroup
      ?.Filter,
  ).toEqual(StorageLensGroup.Filter);
  await api.deleteStorageLensGroup({ AccountId, Name });
});
test("S3 Control object lambda configuration round trip", async () => {
  const Name = "lambda-point";
  const Configuration = {
    SupportingAccessPoint: `arn:aws:s3:${region}:${AccountId}:accesspoint/example`,
    TransformationConfigurations: [
      {
        Actions: ["GetObject" as const],
        ContentTransformation: {
          AwsLambda: {
            FunctionArn: `arn:aws:lambda:${region}:${AccountId}:function:transform`,
          },
        },
      },
    ],
  };
  await api.createAccessPointForObjectLambda({
    AccountId,
    Name,
    Configuration,
  });
  expect(
    (await api.getAccessPointConfigurationForObjectLambda({ AccountId, Name }))
      .Configuration,
  ).toMatchObject(Configuration);
  await api.deleteAccessPointForObjectLambda({ AccountId, Name });
});
