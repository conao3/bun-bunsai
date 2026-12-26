import { expect, test } from "bun:test";
import {
  ElasticsearchService,
  ElasticsearchServiceClient,
  UpdateElasticsearchDomainConfigCommand,
} from "@aws-sdk/client-elasticsearch-service";
import { startApp } from "./harness.ts";

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;

const client = () =>
  new ElasticsearchServiceClient({
    endpoint,
    region,
    credentials,
    requestHandler,
  });

test("UpdateElasticsearchDomainConfig returns valid DomainConfig shape", async () => {
  const domainName = `bunsai-es-${Date.now()}`;
  const res = await client().send(
    new UpdateElasticsearchDomainConfigCommand({
      DomainName: domainName,
      ElasticsearchClusterConfig: {
        InstanceType: "m4.large.elasticsearch",
        InstanceCount: 2,
      },
    }),
  );
  expect(res.DomainConfig).toBeDefined();
  expect(
    res.DomainConfig?.ElasticsearchClusterConfig?.Options?.InstanceCount,
  ).toBe(2);
  expect(res.DomainConfig?.ElasticsearchClusterConfig?.Status?.State).toBe(
    "Active",
  );
});

const api = new ElasticsearchService({
  endpoint,
  region,
  credentials,
  requestHandler,
});
test("ES domain lifecycle, tags, options, upgrade and deletion", async () => {
  const DomainName = "example-search";
  const { DomainStatus } = await api.createElasticsearchDomain({
    DomainName,
    ElasticsearchVersion: "7.9",
    TagList: [{ Key: "__proto__", Value: "safe" }],
  });
  const ARN = DomainStatus!.ARN!;
  expect(ARN).toEndWith("/example-search");
  expect(DomainStatus?.ElasticsearchVersion).toBe("7.9");
  await expect(
    api.createElasticsearchDomain({ DomainName }),
  ).rejects.toMatchObject({ name: "ResourceAlreadyExistsException" });
  expect((await api.listDomainNames({})).DomainNames).toContainEqual({
    DomainName,
    EngineType: "Elasticsearch",
  });
  await api.addTags({ ARN, TagList: [{ Key: "constructor", Value: "value" }] });
  await api.removeTags({ ARN, TagKeys: ["constructor"] });
  expect((await api.listTags({ ARN })).TagList).toEqual([
    { Key: "__proto__", Value: "safe" },
  ]);
  await api.updateElasticsearchDomainConfig({
    DomainName,
    SnapshotOptions: { AutomatedSnapshotStartHour: 4 },
  });
  const config = await api.describeElasticsearchDomainConfig({ DomainName });
  expect(
    config.DomainConfig?.SnapshotOptions?.Options?.AutomatedSnapshotStartHour,
  ).toBe(4);
  await api.upgradeElasticsearchDomain({ DomainName, TargetVersion: "7.10" });
  expect(
    (await api.describeElasticsearchDomains({ DomainNames: [DomainName] }))
      .DomainStatusList?.[0]?.ElasticsearchVersion,
  ).toBe("7.10");
  expect(
    (await api.getUpgradeHistory({ DomainName })).UpgradeHistories?.[0]
      ?.UpgradeStatus,
  ).toBe("SUCCEEDED");
  expect(
    (await api.deleteElasticsearchDomain({ DomainName })).DomainStatus?.Deleted,
  ).toBe(true);
  await expect(
    api.describeElasticsearchDomain({ DomainName }),
  ).rejects.toMatchObject({ name: "ResourceNotFoundException" });
});
test("ES validates required fields, length, pattern, nested patterns and query ranges before creation", async () => {
  for (const DomainName of ["ab", "a".repeat(29), "aBad", "", "-domain"]) {
    await expect(
      api.createElasticsearchDomain({ DomainName }),
    ).rejects.toMatchObject({
      name: "ValidationException",
      $metadata: { httpStatusCode: 400 },
    });
  }
  const DomainName = "invalid-count";
  await expect(
    api.createElasticsearchDomain({
      DomainName,
      CognitoOptions: { Enabled: true, UserPoolId: "invalid" },
    }),
  ).rejects.toMatchObject({ name: "ValidationException" });
  await expect(
    api.describeElasticsearchDomain({ DomainName }),
  ).rejects.toMatchObject({ name: "ResourceNotFoundException" });
  await expect(
    api.listElasticsearchVersions({ MaxResults: 101 }),
  ).rejects.toMatchObject({ name: "ValidationException" });
  const first = await api.listElasticsearchVersions({ MaxResults: 1 });
  expect(first.ElasticsearchVersions).toHaveLength(1);
  expect(
    (
      await api.listElasticsearchVersions({
        MaxResults: 1,
        NextToken: first.NextToken,
      })
    ).ElasticsearchVersions,
  ).not.toEqual(first.ElasticsearchVersions);
  const res = await startApp().gwFetch("http://es.test/2015-01-01/es/domain", {
    method: "POST",
    headers: {
      authorization:
        "AWS4-HMAC-SHA256 Credential=test/20260101/us-east-1/es/aws4_request",
    },
    body: "{}",
  });
  expect(res.status).toBe(400);
  expect(await res.text()).toContain("DomainName");
});
test("ES packages, cross-cluster connections and VPC endpoints share domain state", async () => {
  const DomainName = "package-domain";
  const { DomainStatus } = await api.createElasticsearchDomain({ DomainName });
  const { PackageDetails } = await api.createPackage({
    PackageName: "dictionary",
    PackageType: "TXT-DICTIONARY",
    PackageSource: { S3BucketName: "dict-bucket", S3Key: "dict.txt" },
  });
  const PackageID = PackageDetails!.PackageID!;
  await api.associatePackage({ DomainName, PackageID });
  expect(
    (await api.listPackagesForDomain({ DomainName }))
      .DomainPackageDetailsList?.[0]?.PackageID,
  ).toBe(PackageID);
  await api.dissociatePackage({ DomainName, PackageID });
  await api.deletePackage({ PackageID });
  const { VpcEndpoint } = await api.createVpcEndpoint({
    DomainArn: DomainStatus!.ARN!,
    VpcOptions: { SubnetIds: ["subnet-00000000"] },
  });
  const VpcEndpointId = VpcEndpoint!.VpcEndpointId!;
  expect(
    (await api.describeVpcEndpoints({ VpcEndpointIds: [VpcEndpointId] }))
      .VpcEndpoints?.[0]?.DomainArn,
  ).toBe(DomainStatus?.ARN);
  await api.deleteVpcEndpoint({ VpcEndpointId });
  const conn = await api.createOutboundCrossClusterSearchConnection({
    SourceDomainInfo: { DomainName },
    DestinationDomainInfo: { DomainName: "other-domain" },
    ConnectionAlias: "secondary",
  });
  const inbound = await api.describeInboundCrossClusterSearchConnections({});
  const id =
    inbound.CrossClusterSearchConnections?.[0]?.CrossClusterSearchConnectionId!;
  const accepted = await api.acceptInboundCrossClusterSearchConnection({
    CrossClusterSearchConnectionId: id,
  });
  expect(
    accepted.CrossClusterSearchConnection?.ConnectionStatus?.StatusCode,
  ).toBe("APPROVED");
  await api.deleteOutboundCrossClusterSearchConnection({
    CrossClusterSearchConnectionId: conn.CrossClusterSearchConnectionId!,
  });
  await api.deleteElasticsearchDomain({ DomainName });
});

test("ES reservations enforce quantity and persist successful purchases", async () => {
  const options = await api.describeReservedElasticsearchInstanceOfferings({});
  const ReservedElasticsearchInstanceOfferingId =
    options.ReservedElasticsearchInstanceOfferings![0]
      .ReservedElasticsearchInstanceOfferingId!;
  const purchase = {
    ReservedElasticsearchInstanceOfferingId,
    ReservationName: "reserved",
  };
  await expect(
    api.purchaseReservedElasticsearchInstanceOffering({
      ...purchase,
      InstanceCount: 0,
    }),
  ).rejects.toMatchObject({ name: "ValidationException" });
  const { ReservedElasticsearchInstanceId } =
    await api.purchaseReservedElasticsearchInstanceOffering({
      ...purchase,
      InstanceCount: 2,
    });
  const result = await api.describeReservedElasticsearchInstances({
    ReservedElasticsearchInstanceId,
  });
  expect(
    result.ReservedElasticsearchInstances?.[0]?.ElasticsearchInstanceCount,
  ).toBe(2);
});
