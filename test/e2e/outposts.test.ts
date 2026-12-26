import { expect, test } from "bun:test";
import { startApp } from "./harness.ts";
import {
  CancelCapacityTaskCommand,
  CancelOrderCommand,
  CreateOrderCommand,
  CreateOutpostCommand,
  CreateRenewalCommand,
  CreateSiteCommand,
  DeleteOutpostCommand,
  DeleteSiteCommand,
  GetCapacityTaskCommand,
  GetCatalogItemCommand,
  GetConnectionCommand,
  GetOrderCommand,
  GetOutpostBillingInformationCommand,
  GetOutpostCommand,
  GetOutpostInstanceTypesCommand,
  GetOutpostSupportedInstanceTypesCommand,
  GetRenewalPricingCommand,
  GetSiteAddressCommand,
  GetSiteCommand,
  ListAssetInstancesCommand,
  ListAssetsCommand,
  ListBlockingInstancesForCapacityTaskCommand,
  ListCapacityTasksCommand,
  ListCatalogItemsCommand,
  ListOrdersCommand,
  ListOutpostsCommand,
  ListSitesCommand,
  ListTagsForResourceCommand,
  OutpostsClient,
  StartCapacityTaskCommand,
  StartConnectionCommand,
  StartOutpostDecommissionCommand,
  TagResourceCommand,
  UntagResourceCommand,
  UpdateOutpostCommand,
  UpdateSiteAddressCommand,
  UpdateSiteCommand,
  UpdateSiteRackPhysicalPropertiesCommand,
} from "@aws-sdk/client-outposts";

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;

const outposts = () =>
  new OutpostsClient({ endpoint, region, credentials, requestHandler });

test("Outposts outpost roundtrip", async () => {
  const client = outposts();
  const name = `bunsai_e2e_${Date.now()}`;
  const siteId = "os-1234567890abcdef0";

  const created = await client.send(
    new CreateOutpostCommand({ Name: name, SiteId: siteId }),
  );
  const id = created.Outpost?.OutpostId;
  expect(typeof id).toBe("string");
  expect(created.Outpost?.Name).toBe(name);
  expect(created.Outpost?.SiteId).toBe(siteId);
  expect(created.Outpost?.OutpostArn).toContain(`outpost/${id}`);

  const got = await client.send(
    new GetOutpostCommand({ OutpostId: id as string }),
  );
  expect(got.Outpost?.OutpostId).toBe(id);
  expect(got.Outpost?.Name).toBe(name);
  expect(got.Outpost?.LifeCycleStatus).toBe("ACTIVE");

  const listed = await client.send(new ListOutpostsCommand({}));
  expect((listed.Outposts ?? []).map((o) => o.OutpostId)).toContain(id);

  await client.send(new DeleteOutpostCommand({ OutpostId: id as string }));
  await expect(
    client.send(new GetOutpostCommand({ OutpostId: id as string })),
  ).rejects.toThrow();
});

test("Outposts UpdateOutpost", async () => {
  const client = outposts();
  const created = await client.send(
    new CreateOutpostCommand({
      Name: `upd_${Date.now()}`,
      SiteId: "os-de1b17cf2f94da62c",
    }),
  );
  const id = created.Outpost?.OutpostId as string;

  const updated = await client.send(
    new UpdateOutpostCommand({ OutpostId: id, Name: "updated-name" }),
  );
  expect(updated.Outpost?.Name).toBe("updated-name");

  await client.send(new DeleteOutpostCommand({ OutpostId: id }));
});

test("Outposts site roundtrip", async () => {
  const client = outposts();
  const name = `site_${Date.now()}`;

  const created = await client.send(new CreateSiteCommand({ Name: name }));
  const id = created.Site?.SiteId;
  expect(typeof id).toBe("string");
  expect(created.Site?.Name).toBe(name);
  expect(created.Site?.SiteArn).toContain(`site/${id}`);

  const got = await client.send(new GetSiteCommand({ SiteId: id as string }));
  expect(got.Site?.SiteId).toBe(id);

  const listed = await client.send(new ListSitesCommand({}));
  expect((listed.Sites ?? []).map((s) => s.SiteId)).toContain(id);

  const upd = await client.send(
    new UpdateSiteCommand({ SiteId: id as string, Name: "renamed-site" }),
  );
  expect(upd.Site?.Name).toBe("renamed-site");

  await client.send(new DeleteSiteCommand({ SiteId: id as string }));
  await expect(
    client.send(new GetSiteCommand({ SiteId: id as string })),
  ).rejects.toThrow();
});

test("Outposts site address", async () => {
  const client = outposts();
  const created = await client.send(
    new CreateSiteCommand({ Name: `addr_${Date.now()}` }),
  );
  const id = created.Site?.SiteId as string;

  await client.send(
    new UpdateSiteAddressCommand({
      SiteId: id,
      AddressType: "OPERATING_ADDRESS",
      Address: {
        ContactName: "Test User",
        ContactPhoneNumber: "+1-555-0100",
        AddressLine1: "1 Main St",
        City: "Seattle",
        StateOrRegion: "WA",
        PostalCode: "98101",
        CountryCode: "US",
      },
    }),
  );

  const addr = await client.send(
    new GetSiteAddressCommand({
      SiteId: id,
      AddressType: "OPERATING_ADDRESS",
    }),
  );
  expect(addr.Address?.City).toBe("Seattle");
  expect(addr.AddressType).toBe("OPERATING_ADDRESS");

  await client.send(new DeleteSiteCommand({ SiteId: id }));
});

test("Outposts UpdateSiteRackPhysicalProperties", async () => {
  const client = outposts();
  const created = await client.send(
    new CreateSiteCommand({ Name: `rack_${Date.now()}` }),
  );
  const id = created.Site?.SiteId as string;

  const upd = await client.send(
    new UpdateSiteRackPhysicalPropertiesCommand({
      SiteId: id,
      PowerDrawKva: "POWER_5_KVA",
      UplinkGbps: "UPLINK_1G",
    }),
  );
  expect(upd.Site?.SiteId).toBe(id);

  await client.send(new DeleteSiteCommand({ SiteId: id }));
});

test("Outposts order roundtrip", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `ord_${Date.now()}`,
      SiteId: "os-263e205457700c77b",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const created = await client.send(
    new CreateOrderCommand({
      OutpostIdentifier: outpostId,
      PaymentOption: "NO_UPFRONT",
      LineItems: [{ CatalogItemId: "OR-GFQKQT6", Quantity: 1 }],
    }),
  );
  const orderId = created.Order?.OrderId;
  expect(typeof orderId).toBe("string");
  expect(created.Order?.Status).toBe("RECEIVED");

  const got = await client.send(
    new GetOrderCommand({ OrderId: orderId as string }),
  );
  expect(got.Order?.OrderId).toBe(orderId);

  const listed = await client.send(new ListOrdersCommand({}));
  expect((listed.Orders ?? []).map((o) => o.OrderId)).toContain(orderId);

  await client.send(new CancelOrderCommand({ OrderId: orderId as string }));
  const cancelled = await client.send(
    new GetOrderCommand({ OrderId: orderId as string }),
  );
  expect(cancelled.Order?.Status).toBe("CANCELLED");

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts CreateRenewal", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `ren_${Date.now()}`,
      SiteId: "os-02030abc085a4da85",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const renewal = await client.send(
    new CreateRenewalCommand({
      OutpostIdentifier: outpostId,
      PaymentOption: "NO_UPFRONT",
      PaymentTerm: "ONE_YEAR",
    }),
  );
  expect(renewal.PaymentOption).toBe("NO_UPFRONT");
  expect(renewal.OutpostId).toBe(outpostId);

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts capacity task roundtrip", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `cap_${Date.now()}`,
      SiteId: "os-867aa4756e85059e9",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const started = await client.send(
    new StartCapacityTaskCommand({
      OutpostIdentifier: outpostId,
      InstancePools: [{ InstanceType: "m5.xlarge", Count: 1 }],
    }),
  );
  const taskId = started.CapacityTaskId;
  expect(typeof taskId).toBe("string");
  expect(started.CapacityTaskStatus).toBe("COMPLETED");

  const got = await client.send(
    new GetCapacityTaskCommand({
      OutpostIdentifier: outpostId,
      CapacityTaskId: taskId as string,
    }),
  );
  expect(got.CapacityTaskId).toBe(taskId);

  const listed = await client.send(new ListCapacityTasksCommand({}));
  expect((listed.CapacityTasks ?? []).map((t) => t.CapacityTaskId)).toContain(
    taskId,
  );

  const blocking = await client.send(
    new ListBlockingInstancesForCapacityTaskCommand({
      OutpostIdentifier: outpostId,
      CapacityTaskId: taskId as string,
    }),
  );
  expect(blocking.BlockingInstances).toBeDefined();

  await client.send(
    new CancelCapacityTaskCommand({
      OutpostIdentifier: outpostId,
      CapacityTaskId: taskId as string,
    }),
  );
  const cancelled = await client.send(
    new GetCapacityTaskCommand({
      OutpostIdentifier: outpostId,
      CapacityTaskId: taskId as string,
    }),
  );
  expect(cancelled.CapacityTaskStatus).toBe("CANCELLED");

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts catalog operations", async () => {
  const client = outposts();

  const listed = await client.send(new ListCatalogItemsCommand({}));
  expect((listed.CatalogItems ?? []).length).toBeGreaterThan(0);
  const itemId = listed.CatalogItems?.[0]?.CatalogItemId as string;

  const got = await client.send(
    new GetCatalogItemCommand({ CatalogItemId: itemId }),
  );
  expect(got.CatalogItem?.CatalogItemId).toBe(itemId);
});

test("Outposts instance types", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `itype_${Date.now()}`,
      SiteId: "os-379f71e4c7de5694b",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const types = await client.send(
    new GetOutpostInstanceTypesCommand({ OutpostId: outpostId }),
  );
  expect((types.InstanceTypes ?? []).length).toBeGreaterThan(0);

  const supported = await client.send(
    new GetOutpostSupportedInstanceTypesCommand({
      OutpostIdentifier: outpostId,
    }),
  );
  expect((supported.InstanceTypes ?? []).length).toBeGreaterThan(0);

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts billing and renewal pricing", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `bill_${Date.now()}`,
      SiteId: "os-1c8fcd51f9110af9b",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const billing = await client.send(
    new GetOutpostBillingInformationCommand({ OutpostIdentifier: outpostId }),
  );
  expect(billing.Subscriptions).toBeDefined();

  const pricing = await client.send(
    new GetRenewalPricingCommand({ OutpostIdentifier: outpostId }),
  );
  expect(pricing.PricingResult).toBe("PRICED");

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts asset operations", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `asset_${Date.now()}`,
      SiteId: "os-d3e75600d219ac525",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const assets = await client.send(
    new ListAssetsCommand({ OutpostIdentifier: outpostId }),
  );
  expect(assets.Assets).toBeDefined();

  const instances = await client.send(
    new ListAssetInstancesCommand({ OutpostIdentifier: outpostId }),
  );
  expect(instances.AssetInstances).toBeDefined();

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts StartConnection and GetConnection", async () => {
  const client = outposts();

  const conn = await client.send(
    new StartConnectionCommand({
      AssetId: "asset123",
      ClientPublicKey: btoa("a".repeat(32)),
      NetworkInterfaceDeviceIndex: 0,
      DeviceSerialNumber: "SN12345",
    }),
  );
  expect(typeof conn.ConnectionId).toBe("string");
  expect(typeof conn.UnderlayIpAddress).toBe("string");

  const got = await client.send(
    new GetConnectionCommand({ ConnectionId: conn.ConnectionId as string }),
  );
  expect(got.ConnectionId).toBe(conn.ConnectionId);
  expect(got.ConnectionDetails).toBeDefined();
});

test("Outposts fidelity: tag round-trip, pagination, delete cleanup", async () => {
  const client = outposts();
  const name = `fidelity_${Date.now()}`;

  const created = await client.send(
    new CreateOutpostCommand({
      Name: name,
      SiteId: "os-e3e6eb394af87b52f",
      Tags: { created: "yes", env: "staging" },
    }),
  );
  const id = created.Outpost?.OutpostId as string;
  const arn = created.Outpost?.OutpostArn as string;

  const got = await client.send(new GetOutpostCommand({ OutpostId: id }));
  expect(got.Outpost?.Tags?.["created"]).toBe("yes");
  expect(got.Outpost?.Tags?.["env"]).toBe("staging");

  await client.send(
    new TagResourceCommand({
      ResourceArn: arn,
      Tags: { env: "prod", team: "infra" },
    }),
  );

  const listed = await client.send(
    new ListTagsForResourceCommand({ ResourceArn: arn }),
  );
  expect(listed.Tags?.["created"]).toBe("yes");
  expect(listed.Tags?.["env"]).toBe("prod");
  expect(listed.Tags?.["team"]).toBe("infra");

  const gotAfterTag = await client.send(
    new GetOutpostCommand({ OutpostId: id }),
  );
  expect(gotAfterTag.Outpost?.Tags?.["env"]).toBe("prod");
  expect(gotAfterTag.Outpost?.Tags?.["team"]).toBe("infra");

  const extra1 = await client.send(
    new CreateOutpostCommand({
      Name: `${name}_az_a`,
      SiteId: "os-e3e6eb394af87b52f",
      AvailabilityZone: "us-east-1a",
    }),
  );
  const extra2 = await client.send(
    new CreateOutpostCommand({
      Name: `${name}_az_b`,
      SiteId: "os-e3e6eb394af87b52f",
      AvailabilityZone: "us-east-1b",
    }),
  );
  const extraId1 = extra1.Outpost?.OutpostId as string;
  const extraId2 = extra2.Outpost?.OutpostId as string;

  const page1 = await client.send(
    new ListOutpostsCommand({
      MaxResults: 1,
      LifeCycleStatusFilter: ["ACTIVE"],
    }),
  );
  expect((page1.Outposts ?? []).length).toBe(1);
  expect(typeof page1.NextToken).toBe("string");

  const page2 = await client.send(
    new ListOutpostsCommand({ MaxResults: 1, NextToken: page1.NextToken }),
  );
  expect((page2.Outposts ?? []).length).toBe(1);

  const azFiltered = await client.send(
    new ListOutpostsCommand({ AvailabilityZoneFilter: ["us-east-1a"] }),
  );
  const azIds = (azFiltered.Outposts ?? []).map((o) => o.OutpostId);
  expect(azIds).toContain(extraId1);
  expect(azIds).not.toContain(extraId2);

  await client.send(new DeleteOutpostCommand({ OutpostId: id }));

  const afterDelete = await client.send(
    new ListTagsForResourceCommand({ ResourceArn: arn }),
  );
  expect(Object.keys(afterDelete.Tags ?? {}).length).toBe(0);

  await client.send(new DeleteOutpostCommand({ OutpostId: extraId1 }));
  await client.send(new DeleteOutpostCommand({ OutpostId: extraId2 }));
});

test("Outposts StartOutpostDecommission", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `decom_${Date.now()}`,
      SiteId: "os-315370afef6a974f3",
    }),
  );
  const outpostId = outpost.Outpost?.OutpostId as string;

  const result = await client.send(
    new StartOutpostDecommissionCommand({ OutpostIdentifier: outpostId }),
  );
  expect(result.Status).toBe("REQUESTED");

  await client.send(new DeleteOutpostCommand({ OutpostId: outpostId }));
});

test("Outposts tag operations", async () => {
  const client = outposts();
  const outpost = await client.send(
    new CreateOutpostCommand({
      Name: `tag_${Date.now()}`,
      SiteId: "os-6e52f3a8c54b0fefe",
    }),
  );
  const arn = outpost.Outpost?.OutpostArn as string;

  await client.send(
    new TagResourceCommand({
      ResourceArn: arn,
      Tags: { env: "test", team: "ops" },
    }),
  );

  const tagged = await client.send(
    new ListTagsForResourceCommand({ ResourceArn: arn }),
  );
  expect(tagged.Tags?.["env"]).toBe("test");
  expect(tagged.Tags?.["team"]).toBe("ops");

  await client.send(
    new UntagResourceCommand({ ResourceArn: arn, TagKeys: ["team"] }),
  );

  const untagged = await client.send(
    new ListTagsForResourceCommand({ ResourceArn: arn }),
  );
  expect(untagged.Tags?.["env"]).toBe("test");
  expect(untagged.Tags?.["team"]).toBeUndefined();

  await client.send(
    new DeleteOutpostCommand({
      OutpostId: outpost.Outpost?.OutpostId as string,
    }),
  );
});
