import { awsError } from "../core/framework.ts";
import { resolveRestOperation } from "../core/router.ts";
import { lazyServiceModel } from "../core/shapes.ts";
import type {
  OperationHandler,
  ParsedRequest,
  ServiceContext,
  ServiceDefinition,
} from "../core/types.ts";

const model = lazyServiceModel(
  () => import("../../models/s3control.json", { with: { type: "json" } }),
);

type Fields = Record<string, unknown>;
type Tag = { Key: string; Value: string };
const now = () => new Date().toISOString();
const missing = (code: string, id: unknown): never => {
  throw awsError(code, `Resource not found: ${id}`, 404);
};
const idFields = new Map([
  ["point", "Name"],
  ["lambda", "Name"],
  ["bucket", "Bucket"],
  ["job", "JobId"],
  ["group", "Name"],
  ["lens", "ConfigId"],
  ["location", "AccessGrantsLocationId"],
  ["grant", "AccessGrantId"],
  ["mrap", "Name"],
  ["request", "RequestTokenARN"],
  ["tags", "ResourceArn"],
]);

// The signing service is S3. Namespace control resources by the target account
// as well as the caller and region in the scoped store.
class Control {
  readonly account: string;
  constructor(
    readonly input: Fields,
    readonly ctx: ServiceContext,
  ) {
    this.account = String(input.AccountId ?? ctx.account);
  }
  arn(path: string) {
    return `arn:aws:s3:${this.ctx.region}:${this.account}:${path}`;
  }
  prefix(kind: string) {
    return `s3control/${this.account}/${kind}/`;
  }
  key(kind: string, id?: unknown) {
    return (
      this.prefix(kind) +
      String(id ?? this.input[idFields.get(kind) ?? ""] ?? "default")
    );
  }
  get(kind: string, id?: unknown) {
    const key = this.key(kind, id);
    return (
      this.ctx.store.get<Fields>(key) ??
      missing(
        kind === "bucket"
          ? "NoSuchBucket"
          : kind === "point"
            ? "NoSuchAccessPoint"
            : "NoSuchResource",
        key,
      )
    );
  }
  set(kind: string, data: Fields, id?: unknown) {
    this.ctx.store.set(this.key(kind, id), data);
    return data;
  }
  create(kind: string, data: Fields, id?: unknown, arn?: string) {
    if (this.ctx.store.get(this.key(kind, id)))
      throw awsError("ConflictException", `${kind} already exists`, 409);
    if (arn && this.input.Tags)
      this.set("tags", { Tags: this.input.Tags }, arn);
    return this.set(kind, data, id);
  }
  update(kind: string, changes: Fields) {
    return this.set(kind, { ...this.get(kind), ...changes });
  }
  remove(kind: string, id?: unknown) {
    const key = this.key(kind, id);
    const data = this.ctx.store.get<Fields>(key);
    const arnField = kindArn.get(kind);
    if (arnField && data?.[arnField])
      this.ctx.store.delete(this.key("tags", data[arnField]));
    this.ctx.store.delete(key);
    return {};
  }
  all(kind: string) {
    return this.ctx.store
      .list<Fields>()
      .filter(({ key }) => key.startsWith(this.prefix(kind)))
      .map(({ value }) => value);
  }
  list(
    kind: string,
    field: string,
    filter: (row: Fields) => boolean = () => true,
    view: (row: Fields) => Fields = (row) => row,
  ) {
    const rows = this.all(kind).filter(filter);
    const start = Number(this.input.NextToken ?? 0);
    if (!Number.isSafeInteger(start) || start < 0)
      throw awsError("InvalidParameterValue", "Invalid NextToken", 400);
    const end = start + Number(this.input.MaxResults ?? 1000);
    return {
      [field]: rows.slice(start, end).map(view),
      NextToken: end < rows.length ? String(end) : undefined,
    };
  }
  tags() {
    return this.ctx.store.get<{ Tags: Tag[] }>(this.key("tags"))?.Tags ?? [];
  }
}
const kindArn = new Map([
  ["point", "AccessPointArn"],
  ["grant", "AccessGrantArn"],
  ["location", "AccessGrantsLocationArn"],
  ["instance", "AccessGrantsInstanceArn"],
  ["group", "StorageLensGroupArn"],
]);
const control =
  (fn: (c: Control, input: Fields) => unknown): OperationHandler =>
  (input, ctx) =>
    fn(new Control(input, ctx), input);
const get = (kind: string, wrapper?: string) =>
  control((c) => (wrapper ? { [wrapper]: c.get(kind) } : c.get(kind)));
const remove = (kind: string) => control((c) => c.remove(kind));
const putField = (kind: string, field: string) =>
  control((c, i) => {
    c.update(kind, { [field]: i[field] });
    return {};
  });
const clearField = (kind: string, field: string) =>
  control((c) => {
    c.update(kind, { [field]: undefined });
    return {};
  });
const field = (kind: string, name: string, code = "NoSuchConfiguration") =>
  control((c) => ({ [name]: c.get(kind)[name] ?? missing(code, name) }));
const policyStatus = (policy: unknown) => {
  let isPublic = false;
  if (typeof policy === "string") {
    try {
      const { Statement } = JSON.parse(policy);
      isPublic = [Statement]
        .flat()
        .some(
          (s) =>
            s?.Effect === "Allow" &&
            (s.Principal === "*" || s.Principal?.AWS === "*") &&
            !s.Condition,
        );
    } catch {
      throw awsError("MalformedPolicy", "Invalid policy document", 400);
    }
  }
  return { IsPublic: isPublic };
};
const accessPointPolicyStatus = (kind: string) =>
  control((c) => ({ PolicyStatus: policyStatus(c.get(kind).Policy) }));
const matchesScope = (scope: string, target: string) =>
  scope.endsWith("*")
    ? target.startsWith(scope.slice(0, -1))
    : target === scope;
const listGrants = (field: string) =>
  control((c, i) =>
    c.list("grant", field, (row) => {
      const grantee = row.Grantee as Fields;
      return (
        ["GranteeType", "GranteeIdentifier"].every(
          (k) => !i[k] || i[k] === grantee[k],
        ) &&
        ["GrantScope", "Permission", "ApplicationArn"].every(
          (k) => !i[k] || i[k] === row[k],
        )
      );
    }),
  );
const jobUpdate = (status: boolean) =>
  control((c, i) => {
    const changes = status
      ? {
          Status: i.RequestedJobStatus,
          StatusUpdateReason: i.StatusUpdateReason,
        }
      : { Priority: i.Priority };
    c.update("job", changes);
    return { JobId: i.JobId, ...changes };
  });
const multiRegion = (
  operation:
    | "CreateMultiRegionAccessPoint"
    | "DeleteMultiRegionAccessPoint"
    | "PutMultiRegionAccessPointPolicy",
) =>
  control((c, i) => {
    const details = i.Details as Fields;
    const id = details.Name;
    const token = c.arn(`async-request/mrap/${i.ClientToken}`);
    if (c.ctx.store.get(c.key("request", token)))
      return { RequestTokenARN: token };
    if (operation === "CreateMultiRegionAccessPoint") {
      const Routes = (details.Regions as Fields[]).map(
        ({ Bucket, Region }) => ({
          Bucket,
          Region: Region ?? c.ctx.region,
          TrafficDialPercentage: 100,
        }),
      );
      c.create(
        "mrap",
        {
          ...details,
          Routes,
          Status: "READY",
          CreatedAt: now(),
          Alias: `a${crypto.randomUUID().slice(0, 8)}.mrap`,
        },
        id,
      );
    } else if (operation === "DeleteMultiRegionAccessPoint")
      c.remove("mrap", id);
    else
      c.set(
        "mrap",
        {
          ...c.get("mrap", id),
          Policy: { Established: { Policy: details.Policy } },
        },
        id,
      );
    c.set(
      "request",
      {
        RequestTokenARN: token,
        CreationTime: now(),
        Operation: operation,
        RequestStatus: "SUCCEEDED",
        RequestParameters: { [`${operation}Request`]: details },
      },
      token,
    );
    return { RequestTokenARN: token };
  });
const findMrap = (c: Control, id: unknown) =>
  c
    .all("mrap")
    .find(
      (row) =>
        row.Name === id ||
        row.Alias === id ||
        String(id).endsWith(`/${row.Alias}`),
    ) ?? missing("NoSuchMultiRegionAccessPoint", id);

const s3control = {
  name: "s3",
  protocol: "rest-xml",
  matches: (req: ParsedRequest) =>
    req.path.startsWith("/v20180820/") ||
    req.headers?.get("host")?.includes("s3-control") === true ||
    req.headers?.has("x-amz-account-id") === true,
  resolveOperation: resolveRestOperation,
  model,
  operations: {
    ListTagsForResource: control((c) => ({ Tags: c.tags() })),
    TagResource: control((c, i) => {
      const tags = new Map(c.tags().map((t) => [t.Key, t]));
      for (const tag of i.Tags as Tag[]) tags.set(tag.Key, tag);
      c.set("tags", { Tags: [...tags.values()] });
      return { $status: 204 };
    }),
    UntagResource: control((c, i) => {
      const keys = new Set(i.TagKeys as string[]);
      c.set("tags", { Tags: c.tags().filter((t) => !keys.has(t.Key)) });
      return { $status: 204 };
    }),
    PutPublicAccessBlock: control((c, i) => {
      c.set("block", {
        PublicAccessBlockConfiguration: i.PublicAccessBlockConfiguration,
      });
      return {};
    }),
    GetPublicAccessBlock: control(
      (c) =>
        c.ctx.store.get(c.key("block")) ??
        missing("NoSuchPublicAccessBlockConfiguration", c.account),
    ),
    DeletePublicAccessBlock: remove("block"),
    CreateAccessPoint: control((c, i) => {
      const AccessPointArn = c.arn(`accesspoint/${i.Name}`);
      const Alias =
        `${String(i.Name).slice(0, 24)}-${crypto.randomUUID().replaceAll("-", "")}-s3alias`.slice(
          -63,
        );
      c.create(
        "point",
        {
          ...i,
          NetworkOrigin: i.VpcConfiguration ? "VPC" : "Internet",
          BucketAccountId: i.BucketAccountId ?? c.account,
          CreationDate: now(),
          AccessPointArn,
          Alias,
          DataSourceId: i.Bucket,
          DataSourceType: "S3",
        },
        i.Name,
        AccessPointArn,
      );
      return { AccessPointArn, Alias };
    }),
    GetAccessPoint: get("point"),
    DeleteAccessPoint: remove("point"),
    ListAccessPoints: control((c, i) =>
      c.list("point", "AccessPointList", (row) =>
        ["Bucket", "DataSourceId", "DataSourceType"].every(
          (k) => !i[k] || row[k] === i[k],
        ),
      ),
    ),
    ListAccessPointsForDirectoryBuckets: control((c, i) =>
      c.list("point", "AccessPointList", (row) =>
        i.DirectoryBucket
          ? row.Bucket === i.DirectoryBucket
          : String(row.Bucket).endsWith("--x-s3"),
      ),
    ),
    PutAccessPointPolicy: putField("point", "Policy"),
    GetAccessPointPolicy: field("point", "Policy", "NoSuchAccessPointPolicy"),
    GetAccessPointPolicyStatus: accessPointPolicyStatus("point"),
    DeleteAccessPointPolicy: clearField("point", "Policy"),
    PutAccessPointScope: putField("point", "Scope"),
    GetAccessPointScope: field("point", "Scope"),
    DeleteAccessPointScope: clearField("point", "Scope"),
    CreateAccessPointForObjectLambda: control((c, i) => {
      const ObjectLambdaAccessPointArn = c
        .arn(`accesspoint/${i.Name}`)
        .replace(":s3:", ":s3-object-lambda:");
      const Alias = {
        Value: `${i.Name}-${crypto.randomUUID().slice(0, 8)}-ol-s3`,
        Status: "READY",
      };
      c.create("lambda", {
        ...i,
        ObjectLambdaAccessPointArn,
        Alias,
        CreationDate: now(),
      });
      return { ObjectLambdaAccessPointArn, Alias };
    }),
    GetAccessPointForObjectLambda: get("lambda"),
    DeleteAccessPointForObjectLambda: remove("lambda"),
    ListAccessPointsForObjectLambda: control((c) =>
      c.list("lambda", "ObjectLambdaAccessPointList"),
    ),
    PutAccessPointConfigurationForObjectLambda: putField(
      "lambda",
      "Configuration",
    ),
    GetAccessPointConfigurationForObjectLambda: field(
      "lambda",
      "Configuration",
    ),
    PutAccessPointPolicyForObjectLambda: putField("lambda", "Policy"),
    GetAccessPointPolicyForObjectLambda: field("lambda", "Policy"),
    GetAccessPointPolicyStatusForObjectLambda:
      accessPointPolicyStatus("lambda"),
    DeleteAccessPointPolicyForObjectLambda: clearField("lambda", "Policy"),
    CreateBucket: control((c, i) => {
      const BucketArn = i.OutpostId
        ? c
            .arn(`outpost/${i.OutpostId}/bucket/${i.Bucket}`)
            .replace(":s3:", ":s3-outposts:")
        : `arn:aws:s3:::${i.Bucket}`;
      c.create("bucket", {
        ...i,
        BucketArn,
        CreationDate: now(),
        PublicAccessBlockEnabled: true,
      });
      return { BucketArn, Location: `/${i.Bucket}` };
    }),
    GetBucket: get("bucket"),
    DeleteBucket: remove("bucket"),
    ListRegionalBuckets: control((c, i) =>
      c.list(
        "bucket",
        "RegionalBucketList",
        (row) => !i.OutpostId || row.OutpostId === i.OutpostId,
      ),
    ),
    PutBucketPolicy: putField("bucket", "Policy"),
    GetBucketPolicy: field("bucket", "Policy", "NoSuchBucketPolicy"),
    DeleteBucketPolicy: clearField("bucket", "Policy"),
    PutBucketLifecycleConfiguration: putField(
      "bucket",
      "LifecycleConfiguration",
    ),
    GetBucketLifecycleConfiguration: control(
      (c) =>
        c.get("bucket").LifecycleConfiguration ??
        missing("NoSuchLifecycleConfiguration", "LifecycleConfiguration"),
    ),
    DeleteBucketLifecycleConfiguration: clearField(
      "bucket",
      "LifecycleConfiguration",
    ),
    PutBucketReplication: putField("bucket", "ReplicationConfiguration"),
    GetBucketReplication: field(
      "bucket",
      "ReplicationConfiguration",
      "ReplicationConfigurationNotFoundError",
    ),
    DeleteBucketReplication: clearField("bucket", "ReplicationConfiguration"),
    PutBucketTagging: putField("bucket", "Tagging"),
    GetBucketTagging: control(
      (c) => c.get("bucket").Tagging ?? missing("NoSuchTagSet", "Tagging"),
    ),
    DeleteBucketTagging: clearField("bucket", "Tagging"),
    PutBucketVersioning: putField("bucket", "VersioningConfiguration"),
    GetBucketVersioning: control(
      (c) => c.get("bucket").VersioningConfiguration ?? {},
    ),
    CreateJob: control((c, i) => {
      const previous = c
        .all("job")
        .find((row) => row.ClientRequestToken === i.ClientRequestToken);
      if (previous) return { JobId: previous.JobId };
      const JobId = crypto.randomUUID();
      c.create(
        "job",
        {
          ...i,
          JobId,
          JobArn: c.arn(`job/${JobId}`),
          CreationTime: now(),
          Status: i.ConfirmationRequired === false ? "Ready" : "Suspended",
          ProgressSummary: {
            TotalNumberOfTasks: 0,
            NumberOfTasksSucceeded: 0,
            NumberOfTasksFailed: 0,
          },
        },
        JobId,
      );
      return { JobId };
    }),
    DescribeJob: get("job", "Job"),
    UpdateJobPriority: jobUpdate(false),
    UpdateJobStatus: jobUpdate(true),
    ListJobs: control((c, i) =>
      c.list(
        "job",
        "Jobs",
        (row) =>
          !Array.isArray(i.JobStatuses) || i.JobStatuses.includes(row.Status),
        (row) => ({
          ...row,
          Operation: Object.keys(row.Operation as Fields)[0],
        }),
      ),
    ),
    PutJobTagging: putField("job", "Tags"),
    GetJobTagging: control((c) => ({ Tags: c.get("job").Tags ?? [] })),
    DeleteJobTagging: clearField("job", "Tags"),
    PutStorageLensConfiguration: control((c, i) => {
      const config = i.StorageLensConfiguration as Fields;
      if (config.Id !== i.ConfigId)
        throw awsError(
          "InvalidParameterValue",
          "Configuration ID mismatch",
          400,
        );
      c.set("lens", {
        ...config,
        StorageLensArn: c.arn(`storage-lens/${i.ConfigId}`),
        HomeRegion: c.ctx.region,
        Tags: i.Tags ?? c.ctx.store.get<Fields>(c.key("lens"))?.Tags,
      });
      return {};
    }),
    GetStorageLensConfiguration: get("lens", "StorageLensConfiguration"),
    DeleteStorageLensConfiguration: remove("lens"),
    ListStorageLensConfigurations: control((c) =>
      c.list("lens", "StorageLensConfigurationList"),
    ),
    PutStorageLensConfigurationTagging: putField("lens", "Tags"),
    GetStorageLensConfigurationTagging: control((c) => ({
      Tags: c.get("lens").Tags ?? [],
    })),
    DeleteStorageLensConfigurationTagging: clearField("lens", "Tags"),
    CreateStorageLensGroup: control((c, i) => {
      const group = i.StorageLensGroup as Fields;
      const arn = c.arn(`storage-lens-group/${group.Name}`);
      c.create(
        "group",
        { ...group, StorageLensGroupArn: arn },
        group.Name,
        arn,
      );
      return {};
    }),
    GetStorageLensGroup: get("group", "StorageLensGroup"),
    DeleteStorageLensGroup: remove("group"),
    UpdateStorageLensGroup: control((c, i) => {
      const group = i.StorageLensGroup as Fields;
      if (group.Name !== i.Name)
        throw awsError("InvalidParameterValue", "Group name mismatch", 400);
      c.update("group", { Filter: group.Filter });
      return {};
    }),
    ListStorageLensGroups: control((c) =>
      c.list("group", "StorageLensGroupList"),
    ),
    CreateAccessGrantsInstance: control((c, i) => {
      const arn = c.arn("access-grants/default");
      return c.create(
        "instance",
        {
          AccessGrantsInstanceId: "default",
          AccessGrantsInstanceArn: arn,
          CreatedAt: now(),
          IdentityCenterArn: i.IdentityCenterArn,
          IdentityCenterInstanceArn: i.IdentityCenterArn,
        },
        "default",
        arn,
      );
    }),
    GetAccessGrantsInstance: get("instance"),
    GetAccessGrantsInstanceForPrefix: control((c, i) => {
      if (
        !c
          .all("location")
          .some(
            (location) =>
              matchesScope(
                String(location.LocationScope),
                String(i.S3Prefix),
              ) || location.LocationScope === "s3://",
          )
      )
        return missing("NoSuchAccessGrantsInstance", i.S3Prefix);
      return c.get("instance");
    }),
    ListAccessGrantsInstances: control((c) =>
      c.list("instance", "AccessGrantsInstancesList"),
    ),
    DeleteAccessGrantsInstance: control((c) => {
      if (c.all("location").length)
        throw awsError(
          "ConflictException",
          "Delete registered locations first",
          409,
        );
      return c.remove("instance");
    }),
    AssociateAccessGrantsIdentityCenter: control((c, i) => {
      c.update("instance", {
        IdentityCenterArn: i.IdentityCenterArn,
        IdentityCenterInstanceArn: i.IdentityCenterArn,
      });
      return {};
    }),
    DissociateAccessGrantsIdentityCenter: control((c) => {
      c.update("instance", {
        IdentityCenterArn: undefined,
        IdentityCenterInstanceArn: undefined,
      });
      return {};
    }),
    PutAccessGrantsInstanceResourcePolicy: control((c, i) => {
      const ResourcePolicy = {
        Policy: i.Policy,
        Organization: i.Organization,
        CreatedAt: now(),
      };
      c.update("instance", { ResourcePolicy });
      return ResourcePolicy;
    }),
    GetAccessGrantsInstanceResourcePolicy: control(
      (c) =>
        c.get("instance").ResourcePolicy ??
        missing("NoSuchResourcePolicy", "ResourcePolicy"),
    ),
    DeleteAccessGrantsInstanceResourcePolicy: clearField(
      "instance",
      "ResourcePolicy",
    ),
    CreateAccessGrantsLocation: control((c, i) => {
      c.get("instance");
      const id = i.LocationScope === "s3://" ? "default" : crypto.randomUUID();
      const arn = c.arn(`access-grants/location/${id}`);
      return c.create(
        "location",
        {
          ...i,
          CreatedAt: now(),
          AccessGrantsLocationId: id,
          AccessGrantsLocationArn: arn,
        },
        id,
        arn,
      );
    }),
    GetAccessGrantsLocation: get("location"),
    UpdateAccessGrantsLocation: control((c, i) =>
      c.update("location", { IAMRoleArn: i.IAMRoleArn }),
    ),
    DeleteAccessGrantsLocation: control((c, i) => {
      if (
        c
          .all("grant")
          .some(
            (row) => row.AccessGrantsLocationId === i.AccessGrantsLocationId,
          )
      )
        throw awsError("ConflictException", "Delete access grants first", 409);
      return c.remove("location");
    }),
    ListAccessGrantsLocations: control((c, i) =>
      c.list(
        "location",
        "AccessGrantsLocationsList",
        (row) => !i.LocationScope || row.LocationScope === i.LocationScope,
      ),
    ),
    CreateAccessGrant: control((c, i) => {
      const location = c.get("location");
      const id = crypto.randomUUID();
      const arn = c.arn(`access-grants/grant/${id}`);
      const prefix =
        (i.AccessGrantsLocationConfiguration as Fields | undefined)
          ?.S3SubPrefix ?? "";
      const GrantScope = prefix
        ? String(location.LocationScope).replace(/\*$/, "") + prefix
        : location.LocationScope;
      return c.create(
        "grant",
        {
          ...i,
          CreatedAt: now(),
          AccessGrantId: id,
          AccessGrantArn: arn,
          GrantScope,
        },
        id,
        arn,
      );
    }),
    GetAccessGrant: get("grant"),
    DeleteAccessGrant: remove("grant"),
    ListAccessGrants: listGrants("AccessGrantsList"),
    ListCallerAccessGrants: listGrants("CallerAccessGrantsList"),
    GetDataAccess: control((c, i) => {
      const grant = c
        .all("grant")
        .find(
          (row) =>
            (row.Permission === i.Permission ||
              row.Permission === "READWRITE") &&
            matchesScope(String(row.GrantScope), String(i.Target)),
        );
      if (!grant)
        throw awsError("AccessDenied", "No matching access grant", 403);
      return {
        MatchedGrantTarget: grant.GrantScope,
        Grantee: grant.Grantee,
        Credentials: {
          AccessKeyId: `ASIA${c.account}TEST`,
          SecretAccessKey: "bunsai-local",
          SessionToken: crypto.randomUUID(),
          Expiration: new Date(
            Date.now() + Number(i.DurationSeconds ?? 3600) * 1000,
          ).toISOString(),
        },
      };
    }),
    CreateMultiRegionAccessPoint: multiRegion("CreateMultiRegionAccessPoint"),
    DeleteMultiRegionAccessPoint: multiRegion("DeleteMultiRegionAccessPoint"),
    PutMultiRegionAccessPointPolicy: multiRegion(
      "PutMultiRegionAccessPointPolicy",
    ),
    DescribeMultiRegionAccessPointOperation: get("request", "AsyncOperation"),
    GetMultiRegionAccessPoint: get("mrap", "AccessPoint"),
    ListMultiRegionAccessPoints: control((c) => c.list("mrap", "AccessPoints")),
    GetMultiRegionAccessPointPolicy: field("mrap", "Policy"),
    GetMultiRegionAccessPointPolicyStatus: control((c) => {
      const policy = c.get("mrap").Policy as
        { Established: { Policy: string } } | undefined;
      return { Established: policyStatus(policy?.Established.Policy) };
    }),
    GetMultiRegionAccessPointRoutes: control((c, i) => ({
      Mrap: i.Mrap,
      Routes: findMrap(c, i.Mrap).Routes,
    })),
    SubmitMultiRegionAccessPointRoutes: control((c, i) => {
      const point = findMrap(c, i.Mrap);
      const Routes = (point.Routes as Fields[]).map((route) => ({ ...route }));
      for (const update of i.RouteUpdates as Fields[]) {
        const route = Routes.find((row) =>
          update.Bucket
            ? row.Bucket === update.Bucket
            : row.Region === update.Region,
        );
        if (!route)
          throw awsError("InvalidParameterValue", "Unknown route", 400);
        route.TrafficDialPercentage = update.TrafficDialPercentage;
      }
      c.set("mrap", { ...point, Routes }, point.Name);
      return {};
    }),
  },
} as const satisfies ServiceDefinition;
export default s3control;
