<p align="center">
  <img src="docs/assets/banner.png" alt="bunsai: Local AWS API emulator built with Bun (LocalStack alternative)" width="880">
</p>

<p align="center"><strong>Local AWS API emulator built with Bun (LocalStack alternative)</strong></p>

<p align="center">
  <a href="https://github.com/conao3/bun-bunsai/actions/workflows/ci.yml"><img src="https://github.com/conao3/bun-bunsai/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="https://github.com/conao3/bun-bunsai/releases"><img src="https://img.shields.io/github/v/tag/conao3/bun-bunsai" alt="Latest tag"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/conao3/bun-bunsai" alt="License: Apache-2.0"></a>
  <a href="https://github.com/conao3/bun-bunsai/stargazers"><img src="https://img.shields.io/github/stars/conao3/bun-bunsai?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Install</a> |
  <a href="#pointing-clients-at-bunsai">Usage</a> |
  <a href="CONTRIBUTING.md">Contribution</a> |
  <a href="#license">License</a>
</p>

<h1>bunsai</h1>

A stateful AWS mock server built in [Bun](https://bun.sh). Think LocalStack, rebuilt from scratch as a zero-dependency Bun process.

The name `bunsai` plays on `Bun` and _bonsai_ (盆栽), cultivating a miniature collection of many AWS services inside a single local process.

`bunsai` reads the same service definitions the AWS SDK ships internally (botocore `service-2.json` / Smithy models) and drives all protocol encoding/decoding from that model data, so adding or extending a service is a matter of writing handlers, not hand-rolling wire formats.

> **Status:** **146 AWS services** across all 5 AWS wire protocols. **146 of 146 services at 100% modeled-operation coverage**, with 150+ parity fixtures verified against real AWS and 3 validation layers (e2e / conformance / parity). See [STATUS.md](./STATUS.md) for the live coverage table.

## Quick Start

### Option A: Single binary (GitHub Releases)

Download the pre-built binary for your platform from the [Releases](https://github.com/conao3/bun-bunsai/releases) page, then:

```sh
# linux-x64
curl -fLo bunsai https://github.com/conao3/bun-bunsai/releases/latest/download/bunsai-linux-x64
chmod +x bunsai
./bunsai
```

```sh
# macOS (Apple Silicon)
curl -fLo bunsai https://github.com/conao3/bun-bunsai/releases/latest/download/bunsai-darwin-arm64
chmod +x bunsai
./bunsai
```

Point any AWS SDK or CLI at the running server:

```sh
aws --endpoint-url http://localhost:4566 \
    --region us-east-1 \
    sqs create-queue --queue-name my-queue
```

Every call shows up in the dashboard at `http://localhost:4566/`:

![Request Log screen with the detail panel of a failed S3 GetObject call](./images/request-log.png)

_Screenshots in this README show demo data in the dark theme._

### Option B: bunx (no install)

```sh
bunx @conao3/bunsai
```

### Option C: From source

```sh
bun install
bun apps/server/src/cli.ts   # AWS gateway + dashboard on :4566
```

bunsai listens on a single port. The same origin serves the AWS gateway, the management API, and the React dashboard:

| Port   | Purpose                                                                           |
| ------ | --------------------------------------------------------------------------------- |
| `4566` | AWS gateway (signed requests) + `/__bunsai/*` management API + `/__dashboard/` UI |

Visiting `http://localhost:4566/` in a browser redirects to `/__dashboard/`. Any request carrying SigV4 / `X-Amz-Target` / a presigned URL is dispatched to the AWS gateway regardless of path.

Override the listen address with an environment variable or a CLI option:

| Variable      | CLI option | Default     | Description                         |
| ------------- | ---------- | ----------- | ----------------------------------- |
| `BUNSAI_PORT` | `--port`   | `4566`      | Listen port (`0` picks a free port) |
| `BUNSAI_HOST` | `--host`   | `127.0.0.1` | Listen hostname or address          |

The CLI options apply to `bunx @conao3/bunsai` and `bun apps/server/src/cli.ts`; the single binary reads the environment variables.

By default, bunsai listens only on the local machine. To listen on all IPv4 interfaces, set `BUNSAI_HOST=0.0.0.0` or pass `--host 0.0.0.0`. Only do this on a trusted network because the management API is unauthenticated and runs Lambda code with its own privileges.

## Performance

Startup time and memory footprint measured on a Linux x64 host (3 runs, median; metric: time-to-first-STS-response).

| Implementation                        | Startup (median) | RSS     |
| ------------------------------------- | ---------------- | ------- |
| bunsai, single binary (linux-x64)     | ~0.7–1.4 s       | ~237 MB |
| LocalStack 3.8.1, `docker run` (cold) | ~3.88 s          | ~404 MB |

Reproduce with:

```sh
bun maint/bin/bench-startup.ts [<bin-path>] [<localstack-image>]
# default bin-path: /tmp/bunsai-bench-bin (built on first run)
# default image:    localstack/localstack:latest
```

## Pointing Clients at bunsai

By default, any key and secret work. With [IAM enforcement](#iam-enforcement), use the access key and secret of an authorized IAM user.

### AWS CLI

```sh
aws --endpoint-url http://localhost:4566 \
    --region us-east-1 \
    sqs create-queue --queue-name my-queue
```

Pass dummy credentials if not already set in your environment:

```sh
AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
  aws --endpoint-url http://localhost:4566 s3 mb s3://my-bucket
```

### AWS SDK v3 (JavaScript / TypeScript)

```ts
import { SQSClient, CreateQueueCommand } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  endpoint: "http://localhost:4566",
  region: "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

await sqs.send(new CreateQueueCommand({ QueueName: "my-queue" }));
```

S3 requires `forcePathStyle: true`:

```ts
import { S3Client, CreateBucketCommand } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  endpoint: "http://localhost:4566",
  region: "us-east-1",
  forcePathStyle: true, // bunsai serves S3 path-style
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

await s3.send(new CreateBucketCommand({ Bucket: "my-bucket" }));
```

### Terraform

```hcl
provider "aws" {
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true

  endpoints {
    s3  = "http://localhost:4566"
    sqs = "http://localhost:4566"
    # add other services as needed
  }
}
```

## Dashboard

![Overview screen with per-service resource, call and error counts](./images/overview.png)

![Resource Browser screen showing the items of a DynamoDB table](./images/resource-browser.png)

_Overview and Resource Browser with demo data in the dark theme._

Open `http://localhost:4566/` in a browser (you will be redirected to `/__dashboard/`) to access the management dashboard:

- **Overview**: per-service call counts, protocol, and status at a glance.
- **Request Log**: live stream of every AWS API call with request/response detail.
- **Resource Browser**: inspect stored resources for any registered service.
- **Snapshots**: save, restore, and delete named state snapshots.
- **Settings**: runtime configuration.

## State Snapshots

![Snapshots screen listing three saved state snapshots](./images/snapshots.png)

_Snapshots with demo data in the dark theme._

bunsai is in-memory: restarting the process clears all state. Snapshots let you checkpoint and restore the full store without restarting.

Open the **Snapshots** tab in the dashboard to save and restore snapshots interactively, or use the management API directly:

```sh
# Save a snapshot (optional name in body)
curl -X POST http://localhost:4566/__bunsai/snapshots \
  -H 'Content-Type: application/json' \
  -d '{"name": "after-seed"}'

# List saved snapshots
curl http://localhost:4566/__bunsai/snapshots

# Restore a snapshot by id
curl -X POST http://localhost:4566/__bunsai/snapshots/<id>/restore
```

## IAM enforcement

Set `BUNSAI_ENFORCE_IAM=1` to require SigV4 and IAM authorization for AWS operations. With the variable unset, the gateway accepts arbitrary credentials and ignores policies. The management API, dashboard and public Cognito discovery documents remain unauthenticated. Use only local test credentials on a trusted machine.

A new process has an empty IAM store and denies all AWS operations under enforcement. To provision the first user, set `BUNSAI_IAM_SEED` to the path of a private JSON file like this one. Replace the example secret and grant only the actions your tests need.

```json
{
  "UserName": "reader",
  "AccessKeyId": "AKIA0000000000000000",
  "SecretAccessKey": "local-example",
  "PolicyDocument": {
    "Statement": {
      "Effect": "Allow",
      "Action": "s3:ListAllMyBuckets",
      "Resource": "*"
    }
  }
}
```

```sh
BUNSAI_ENFORCE_IAM=1 BUNSAI_IAM_SEED=./iam.json bun apps/server/src/cli.ts
```

The seed creates a user, active key and inline policy in account `000000000000`, region `us-east-1`, at startup. The gateway looks for keys in the signing region first, then in `us-east-1`. Use the IAM API with appropriate permissions to manage users, keys and policies. In-memory changes last for the life of the process.

- SigV4 authorization headers allow 15 minutes of clock skew. Presigned URLs expire after the signed lifetime, up to seven days. S3 supports `UNSIGNED-PAYLOAD`. Temporary STS credentials and streaming signatures are unsupported.
- User and group inline policies and attached managed policies use `Allow` and `Deny`. An explicit deny wins. Every requested resource needs a grant. Action matching ignores case, ARN matching preserves case, and both support `*` and `?`. Resource grants require a matching user ARN or `*` principal. Resource denies also match the user's account ID or account root ARN. Unsupported conditions cannot grant access, and conditional denies apply conservatively.
- Resource policies are read from S3 buckets, DynamoDB tables, SQS queues, SNS topics, Secrets Manager secrets, KMS keys and Lambda functions. ARN resolution also covers common IAM, STS, SSM and API Gateway operations. DynamoDB PartiQL statements use the `dynamodb:PartiQL*` actions, and transaction items use the action of each item, such as `dynamodb:PutItem`. `ssm:GetParametersByPath` is authorized against the requested path only. Other operations use the service name and operation with resource `*`. This subset omits role sessions, permission boundaries and organization policies.

## Scope / Limitations

- **In-memory state**: all resources live in process memory; state does not persist across process restarts. Use [snapshots](#state-snapshots) to checkpoint and restore state across runs.
- **Lambda host-spawn execution**: bunsai runs Lambda functions by spawning the host language runtime via `Bun.spawn`. `nodejs*` runs in a child process of the same Bun executable that runs bunsai, so the single binary needs no separate Bun installation; `python*`, `ruby*`, `java*`, `dotnet*`, `provided.al*` and `go1.x` invoke the matching host interpreter (`python3` / `ruby` / `java` / `dotnet`, or the zip's `bootstrap` binary for `provided.al*`). If the required host runtime is not installed, the handler invocation returns `Runtime.NotReady`. Override the interpreter path with `BUNSAI_LAMBDA_PYTHON` / `BUNSAI_LAMBDA_RUBY` / `BUNSAI_LAMBDA_JAVA` / `BUNSAI_LAMBDA_DOTNET`. Memory / CPU limits, VPC config and per-invocation cold-start isolation are not enforced; the spawned process runs with bunsai's host privileges.
- **No `rpcv2Cbor` protocol**: AWS is rolling out a new binary protocol that bunsai does not yet support.
- **No event-stream APIs**: streaming operations such as `Kinesis SubscribeToShard` are not supported.
- **Service fidelity varies**: some services are partial stubs; see [STATUS.md](./STATUS.md) for per-service and per-operation coverage.

S3 object listings use UTF-8 key order. A rolled-up common prefix counts as one
result when paging with a delimiter. In `ListObjectsV2`, set `EncodingType: "url"`
to percent-encode keys, prefixes, the delimiter and `StartAfter` in the response,
or `FetchOwner: true` to include the emulated owner for each object. Pass
`NextContinuationToken` back unchanged as `ContinuationToken` on the next page.

## How it works

The server resolves every request through a single, model-driven pipeline:

```
request → router (service/region/account)
        → framework.dispatch
            → resolve operation + input/output/error shapes
            → codec.parse  (protocol → JS object)
            → validate     (required members)
            → operation handler  (your logic)
            → codec.serialize (JS object → protocol)
        → request log → Response
```

- **Router** (`core/router.ts`) identifies the target service from the SigV4 credential scope, then falls back to `X-Amz-Target` and `Host`.
- **Shape registry** (`core/shapes.ts`) normalizes botocore/Smithy models into a uniform shape table.
- **Codec** (`core/codec/*`) is a single shape-driven implementation covering all five protocols: `query`, `json` (awsJson), `rest-json`, `rest-xml`, and `ec2`.
- **State store** (`core/state.ts`) is a KV store scoped per `(account, region, service)`.
- **Request log** (`core/log.ts`) records every call and streams it to the dashboard over SSE.

A service is just a plain object:

```ts
const myService = {
  name: "sqs", // AWS signingName (lowercase)
  protocol: "json",
  model: loadServiceModel(sqsModel),
  operations: {
    CreateQueue: (input, ctx, req) => {
      /* ... */
    },
  },
} as const satisfies ServiceDefinition;
```

Handlers receive the parsed input, a `(account, region, service)`-scoped `ctx.store`, and the raw request. Errors are thrown via `awsError(code, message, statusCode)` and serialized into the correct per-protocol shape automatically.

## Architecture

Bun workspaces monorepo:

- **`apps/server`**: the emulator backend. Zero runtime dependencies.
  - `src/core/`: router, framework, shapes, codec, state, log.
  - `src/services/`: one file per AWS service, registered in `services/index.ts`.
- **`apps/dashboard`**: React 19 management UI, bundled into the server and served alongside the AWS gateway on `BUNSAI_PORT`.

### Management API

| Endpoint                             | Method   | Description                                                       |
| ------------------------------------ | -------- | ----------------------------------------------------------------- |
| `/__bunsai/meta`                     | `GET`    | uptime, version and listen port                                   |
| `/__bunsai/services`                 | `GET`    | registered services with protocol, status, resource & call counts |
| `/__bunsai/resources?service=<name>` | `GET`    | stored resources for a service                                    |
| `/__bunsai/logs`                     | `GET`    | recent request log entries                                        |
| `/__bunsai/logs/stream`              | `GET`    | live request log (SSE)                                            |
| `/__bunsai/snapshots`                | `GET`    | list saved snapshots                                              |
| `/__bunsai/snapshots`                | `POST`   | create a snapshot (`{ name? }` body)                              |
| `/__bunsai/snapshots/<id>`           | `DELETE` | delete a snapshot                                                 |
| `/__bunsai/snapshots/<id>/restore`   | `POST`   | restore a snapshot                                                |

## Supported protocols

| Protocol         | Services |
| ---------------- | -------- |
| `json` (awsJson) | 74       |
| `rest-json`      | 56       |
| `query`          | 11       |
| `rest-xml`       | 4        |
| `ec2`            | 1        |

## Development

Four gates, all of which must pass before submitting a PR:

```sh
bun test         # e2e round-trips + botocore conformance suite
bun run lint     # TypeScript type check + knip dead-code
bun run fmt      # Prettier (--write; use fmt:check in CI)
bun run build    # production server build
```

Three test layers (see [`STATUS.md`](./STATUS.md)):

- **L0 / e2e**: real `@aws-sdk/v3` clients drive the `bunsai` gateway handler in-process (no HTTP, via a custom `requestHandler`) and assert full round-trips (`test/e2e/`).
- **L1 / conformance**: botocore protocol test suite (`test/conformance/`) drives the codec in-process.
- **L2 / parity**: 150+ recorded real-AWS responses replayed against the mock to verify behavioral fidelity (`test/parity/`).

Coverage and gap tools:

```sh
bun maint/bin/coverage.ts          # per-service coverage table
bun maint/bin/missing.ts <service> # list unimplemented operations
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to record parity fixtures against real AWS.

> AWS service models under `test/vendor/aws-models/` are vendored verbatim from [botocore](https://github.com/boto/botocore) (tag `1.43.19`, Apache-2.0). See `test/vendor/PROVENANCE.md`.

## Releasing

```sh
gh workflow run release.yml --ref master -f version_bump=patch
```

The `Release` workflow bumps the version in `apps/server/package.json`, verifies the package, pushes the version commit and the tag `vX.Y.Z` to `master`, builds the `bunsai-linux-x64` and `bunsai-darwin-arm64` binaries, publishes `@conao3/bunsai` to npm with trusted publishing, and creates the GitHub Release with the binaries attached. If a job after the tag push fails, re-run the failed jobs of the same run.

## License

[Apache-2.0](./LICENSE). Copyright bunsai contributors.
