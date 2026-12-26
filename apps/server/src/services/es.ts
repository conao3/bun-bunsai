import { awsError } from "../core/framework.ts";
import { resolveRestOperation } from "../core/router.ts";
import { lazyServiceModel } from "../core/shapes.ts";
import type {
  OperationHandler,
  ParsedRequest,
  ServiceDefinition,
  ServiceContext,
} from "../core/types.ts";
import opensearch from "./opensearch.ts";

const model = lazyServiceModel(
  () => import("../../models/es.json", { with: { type: "json" } }),
);

type Fields = Record<string, unknown>;
const shared = opensearch.operations;
const versions = [
  "7.10",
  "7.9",
  "7.8",
  "7.7",
  "7.4",
  "7.1",
  "6.8",
  "6.7",
  "6.5",
  "6.4",
  "6.3",
  "6.2",
  "6.0",
  "5.6",
  "5.5",
  "5.3",
  "5.1",
  "2.3",
  "1.5",
];
const page = (input: Fields, key: string, items: unknown[]) => {
  const start = Number(input.NextToken ?? 0);
  if (!Number.isSafeInteger(start) || start < 0)
    throw awsError("ValidationException", "Invalid NextToken", 400);
  const end = start + Number(input.MaxResults ?? items.length);
  return {
    [key]: items.slice(start, end),
    NextToken: end < items.length ? String(end) : undefined,
  };
};

// The two API versions share domains, VPC endpoints, tags and packages.
const domainInput = (input: Fields) => ({
  ...input,
  EngineVersion: `Elasticsearch_${input.ElasticsearchVersion ?? "7.10"}`,
  ClusterConfig: input.ElasticsearchClusterConfig ?? {
    InstanceType: "m4.large.elasticsearch",
    InstanceCount: 1,
    DedicatedMasterEnabled: false,
    ZoneAwarenessEnabled: false,
  },
  EBSOptions: input.EBSOptions ?? {
    EBSEnabled: true,
    VolumeType: "gp2",
    VolumeSize: 10,
  },
});
const extraKey = (name: unknown) => `esOptions/${name}`;
const extras = (ctx: ServiceContext, name: unknown) =>
  ctx.store.get<Fields>(extraKey(name)) ?? {
    SnapshotOptions: { AutomatedSnapshotStartHour: 0 },
  };
const saveOptions = (ctx: ServiceContext, input: Fields) => {
  const options = extras(ctx, input.DomainName);
  for (const field of [
    "SnapshotOptions",
    "VPCOptions",
    "CognitoOptions",
    "EncryptionAtRestOptions",
    "NodeToNodeEncryptionOptions",
    "LogPublishingOptions",
    "DomainEndpointOptions",
    "AutoTuneOptions",
    "DeploymentStrategyOptions",
    "AutomatedSnapshotPauseOptions",
  ]) {
    if (input[field] !== undefined) options[field] = input[field];
  }
  ctx.store.set(extraKey(input.DomainName), options);
};
const status = (ctx: ServiceContext, domain: Fields) => {
  const { EngineVersion, ClusterConfig, ...rest } = domain;
  return {
    ...rest,
    ...extras(ctx, domain.DomainName),
    ElasticsearchVersion: String(EngineVersion).replace(/^Elasticsearch_/, ""),
    ElasticsearchClusterConfig: ClusterConfig,
  };
};
const domainHandler =
  (handler: OperationHandler): OperationHandler =>
  async (input, ctx, req) => {
    const result = (await handler(
      handler === shared.CreateDomain ? domainInput(input) : input,
      ctx,
      req,
    )) as { DomainStatus: Fields };
    if (handler === shared.CreateDomain) {
      ctx.store.set("serviceRole", true);
      saveOptions(ctx, input);
    }
    const DomainStatus = status(ctx, result.DomainStatus);
    if (handler === shared.DeleteDomain) {
      ctx.store.delete(extraKey(input.DomainName));
      ctx.store.delete(`upgrades/${input.DomainName}`);
    }
    return { DomainStatus };
  };
const describeConfig: OperationHandler = async (input, ctx, req) => {
  const { DomainStatus } = (await shared.DescribeDomain(input, ctx, req)) as {
    DomainStatus: Fields;
  };
  const view: Fields = status(ctx, DomainStatus);
  const now = Date.now() / 1000;
  const fields = [
    "ElasticsearchVersion",
    "ElasticsearchClusterConfig",
    "EBSOptions",
    "AccessPolicies",
    "AdvancedOptions",
    ...Object.keys(extras(ctx, input.DomainName)),
  ];
  return {
    DomainConfig: Object.fromEntries(
      fields.map((field) => [
        field,
        {
          Options: view[field],
          Status: {
            CreationDate: now,
            UpdateDate: now,
            UpdateVersion: 1,
            State: "Active",
            PendingDeletion: false,
          },
        },
      ]),
    ),
  };
};
const UpdateElasticsearchDomainConfig: OperationHandler = async (
  input,
  ctx,
  req,
) => {
  if (input.DryRun)
    return {
      DryRunResults: { DeploymentType: "None", Message: "Dry run succeeded" },
    };
  if (ctx.store.get(`domain/${input.DomainName}`)) {
    await shared.UpdateDomainConfig(
      { ...input, ClusterConfig: input.ElasticsearchClusterConfig },
      ctx,
      req,
    );
  } else {
    await shared.CreateDomain(domainInput(input), ctx, req);
  }
  saveOptions(ctx, input);
  return describeConfig(input, ctx, req);
};
const connectionView = ({
  LocalDomainInfo,
  RemoteDomainInfo,
  ConnectionId,
  ConnectionStatus,
  ConnectionAlias,
}: Fields) => ({
  SourceDomainInfo: LocalDomainInfo,
  DestinationDomainInfo: RemoteDomainInfo,
  CrossClusterSearchConnectionId: ConnectionId,
  ConnectionStatus:
    (ConnectionStatus as Fields)?.StatusCode === "ACTIVE" &&
    String(ConnectionId).startsWith("ir-")
      ? { ...(ConnectionStatus as Fields), StatusCode: "APPROVED" }
      : ConnectionStatus,
  ConnectionAlias,
});
const connection =
  (handler: OperationHandler): OperationHandler =>
  async (input, ctx, req) => {
    const result = (await handler(
      {
        ...input,
        LocalDomainInfo: input.SourceDomainInfo,
        RemoteDomainInfo: input.DestinationDomainInfo,
        ConnectionId: input.CrossClusterSearchConnectionId,
      },
      ctx,
      req,
    )) as Fields;
    if (Array.isArray(result.Connections))
      return page(
        input,
        "CrossClusterSearchConnections",
        result.Connections.map(connectionView),
      );
    if (result.Connection)
      return {
        CrossClusterSearchConnection: connectionView(
          result.Connection as Fields,
        ),
      };
    return connectionView(result);
  };
const offering = {
  ReservedElasticsearchInstanceOfferingId:
    "00000000-0000-4000-8000-000000000001",
  ElasticsearchInstanceType: "m4.large.elasticsearch",
  Duration: 31536000,
  FixedPrice: 0,
  UsagePrice: 0.1,
  CurrencyCode: "USD",
  PaymentOption: "No Upfront",
};
const es = {
  name: "es",
  protocol: "rest-json",
  matches: (req: ParsedRequest) => req.path.startsWith("/2015-01-01/"),
  resolveOperation: resolveRestOperation,
  model,
  operations: {
    CreateElasticsearchDomain: domainHandler(shared.CreateDomain),
    DescribeElasticsearchDomain: domainHandler(shared.DescribeDomain),
    DeleteElasticsearchDomain: domainHandler(shared.DeleteDomain),
    DescribeElasticsearchDomains: async (input, ctx, req) => {
      const { DomainStatusList } = (await shared.DescribeDomains(
        input,
        ctx,
        req,
      )) as { DomainStatusList: Fields[] };
      return {
        DomainStatusList: DomainStatusList.map((domain) => status(ctx, domain)),
      };
    },
    ListDomainNames: async (input, ctx, req) => {
      const { DomainNames } = (await shared.ListDomainNames(
        input,
        ctx,
        req,
      )) as { DomainNames: Fields[] };
      return {
        DomainNames: DomainNames.filter(
          (domain) =>
            !input.EngineType || input.EngineType === domain.EngineType,
        ),
      };
    },
    DescribeElasticsearchDomainConfig: describeConfig,
    UpdateElasticsearchDomainConfig,
    DeleteElasticsearchServiceRole: (_input, ctx) => {
      if (ctx.store.list().some(({ key }) => key.startsWith("domain/")))
        throw awsError(
          "ValidationException",
          "Delete domains before deleting the service role",
          400,
        );
      ctx.store.delete("serviceRole");
      return {};
    },
    ListElasticsearchVersions: (input) =>
      page(input, "ElasticsearchVersions", versions),
    ListElasticsearchInstanceTypes: (input) =>
      page(input, "ElasticsearchInstanceTypes", [
        "m4.large.elasticsearch",
        "t2.small.elasticsearch",
        "t3.small.elasticsearch",
        "m5.large.elasticsearch",
        "r5.large.elasticsearch",
      ]),
    DescribeElasticsearchInstanceTypeLimits: shared.DescribeInstanceTypeLimits,
    GetCompatibleElasticsearchVersions: async (input, ctx, req) => {
      let sources = versions;
      if (input.DomainName) {
        const { DomainStatus } = (await shared.DescribeDomain(
          input,
          ctx,
          req,
        )) as { DomainStatus: Fields };
        sources = [status(ctx, DomainStatus).ElasticsearchVersion];
      }
      return {
        CompatibleElasticsearchVersions: sources.map((SourceVersion) => ({
          SourceVersion,
          TargetVersions: versions.slice(
            0,
            Math.max(0, versions.indexOf(SourceVersion)),
          ),
        })),
      };
    },
    UpgradeElasticsearchDomain: async (input, ctx, req) => {
      const result = await shared.UpgradeDomain(input, ctx, req);
      if (!input.PerformCheckOnly) {
        const key = `domain/${input.DomainName}`;
        ctx.store.set(key, {
          ...ctx.store.get<Fields>(key),
          engineVersion: `Elasticsearch_${input.TargetVersion}`,
        });
        const history = `upgrades/${input.DomainName}`;
        ctx.store.set(history, [
          {
            UpgradeName: input.TargetVersion,
            StartTimestamp: Date.now() / 1000,
            UpgradeStatus: "SUCCEEDED",
            StepsList: [],
          },
          ...(ctx.store.get<Fields[]>(history) ?? []),
        ]);
      }
      return result;
    },
    GetUpgradeHistory: async (input, ctx, req) => {
      await shared.DescribeDomain(input, ctx, req);
      return page(
        input,
        "UpgradeHistories",
        ctx.store.get<Fields[]>(`upgrades/${input.DomainName}`) ?? [],
      );
    },
    GetUpgradeStatus: async (input, ctx, req) => {
      await shared.DescribeDomain(input, ctx, req);
      return {
        UpgradeStep: "UPGRADE",
        StepStatus: "SUCCEEDED",
        UpgradeName:
          ctx.store.get<Fields[]>(`upgrades/${input.DomainName}`)?.[0]
            ?.UpgradeName ?? "Elasticsearch Upgrade",
      };
    },
    StartElasticsearchServiceSoftwareUpdate: shared.StartServiceSoftwareUpdate,
    CancelElasticsearchServiceSoftwareUpdate:
      shared.CancelServiceSoftwareUpdate,
    CreateOutboundCrossClusterSearchConnection: connection(
      shared.CreateOutboundConnection,
    ),
    DeleteOutboundCrossClusterSearchConnection: connection(
      shared.DeleteOutboundConnection,
    ),
    DescribeOutboundCrossClusterSearchConnections: connection(
      shared.DescribeOutboundConnections,
    ),
    DescribeInboundCrossClusterSearchConnections: connection(
      shared.DescribeInboundConnections,
    ),
    AcceptInboundCrossClusterSearchConnection: connection(
      shared.AcceptInboundConnection,
    ),
    RejectInboundCrossClusterSearchConnection: connection(
      shared.RejectInboundConnection,
    ),
    DeleteInboundCrossClusterSearchConnection: connection(
      shared.DeleteInboundConnection,
    ),
    DescribeReservedElasticsearchInstanceOfferings: (input) =>
      page(
        input,
        "ReservedElasticsearchInstanceOfferings",
        input.ReservedElasticsearchInstanceOfferingId &&
          input.ReservedElasticsearchInstanceOfferingId !==
            offering.ReservedElasticsearchInstanceOfferingId
          ? []
          : [offering],
      ),
    PurchaseReservedElasticsearchInstanceOffering: (input, ctx) => {
      const id = crypto.randomUUID();
      ctx.store.set(`reservation/${id}`, {
        ...offering,
        ...input,
        ReservedElasticsearchInstanceId: id,
        ElasticsearchInstanceCount: input.InstanceCount ?? 1,
        State: "active",
        StartTime: Date.now() / 1000,
      });
      return {
        ReservedElasticsearchInstanceId: id,
        ReservationName: input.ReservationName,
      };
    },
    DescribeReservedElasticsearchInstances: (input, ctx) =>
      page(
        input,
        "ReservedElasticsearchInstances",
        ctx.store
          .list<Fields>()
          .filter(
            ({ key, value }) =>
              key.startsWith("reservation/") &&
              (!input.ReservedElasticsearchInstanceId ||
                value.ReservedElasticsearchInstanceId ===
                  input.ReservedElasticsearchInstanceId),
          )
          .map(({ value }) => value),
      ),
    AddTags: shared.AddTags,
    AssociatePackage: shared.AssociatePackage,
    AuthorizeVpcEndpointAccess: shared.AuthorizeVpcEndpointAccess,
    CancelDomainConfigChange: shared.CancelDomainConfigChange,
    CreatePackage: shared.CreatePackage,
    CreateVpcEndpoint: shared.CreateVpcEndpoint,
    DeletePackage: shared.DeletePackage,
    DeleteVpcEndpoint: shared.DeleteVpcEndpoint,
    DescribeDomainAutoTunes: shared.DescribeDomainAutoTunes,
    DescribeDomainChangeProgress: shared.DescribeDomainChangeProgress,
    DescribePackages: shared.DescribePackages,
    DescribeVpcEndpoints: shared.DescribeVpcEndpoints,
    DissociatePackage: shared.DissociatePackage,
    GetPackageVersionHistory: shared.GetPackageVersionHistory,
    ListDomainsForPackage: shared.ListDomainsForPackage,
    ListPackagesForDomain: shared.ListPackagesForDomain,
    ListTags: shared.ListTags,
    ListVpcEndpointAccess: shared.ListVpcEndpointAccess,
    ListVpcEndpoints: shared.ListVpcEndpoints,
    ListVpcEndpointsForDomain: shared.ListVpcEndpointsForDomain,
    RemoveTags: shared.RemoveTags,
    RevokeVpcEndpointAccess: shared.RevokeVpcEndpointAccess,
    UpdatePackage: shared.UpdatePackage,
    UpdateVpcEndpoint: shared.UpdateVpcEndpoint,
  },
} as const satisfies ServiceDefinition;
export default es;
