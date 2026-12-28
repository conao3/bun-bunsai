<p align="center"><img src="docs/assets/banner.png" alt="bunsai: Local AWS API emulator built with Bun (LocalStack alternative)" width="880"></p>
<p align="center"><strong>Local AWS API emulator built with Bun (LocalStack alternative)</strong></p>
<p align="center"><a href="https://github.com/conao3/bun-bunsai/actions/workflows/ci.yml"><img src="https://github.com/conao3/bun-bunsai/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a> <a href="https://github.com/conao3/bun-bunsai/releases"><img src="https://img.shields.io/github/v/tag/conao3/bun-bunsai" alt="Latest tag"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/conao3/bun-bunsai" alt="License: Apache-2.0"></a> <a href="https://github.com/conao3/bun-bunsai/stargazers"><img src="https://img.shields.io/github/stars/conao3/bun-bunsai?style=flat" alt="GitHub stars"></a></p>
<p align="center"><a href="#quick-start">Quick start</a> | <a href="#highlights">Highlights</a> | <a href="#documentation">Documentation</a> | <a href="#license">License</a></p>
<h1>bunsai</h1>

Running AWS integration tests locally often means pulling multi-gigabyte Docker images and waiting for heavy container runtimes to boot. `bunsai` is a stateful local AWS API emulator built with Bun that starts in milliseconds without Docker on a single port (`127.0.0.1:4566`). It emulates 146 AWS services across all five AWS wire protocols alongside a built-in management API and React 19 dashboard.

## Quick start

Run `bunsai` directly from npm (`@conao3/bunsai` v1.3.2) with Bun:

```sh
bunx @conao3/bunsai
```

Prebuilt `linux-x64` and `darwin-arm64` binaries are also published on [GitHub Releases](https://github.com/conao3/bun-bunsai/releases). Configure the listening port with `--port` or `BUNSAI_PORT` (defaults to `127.0.0.1:4566`).

Point the AWS CLI or any AWS SDK at the local endpoint:

```sh
aws --endpoint-url http://127.0.0.1:4566 s3 mb s3://demo
# make_bucket: demo
```

## Highlights

- **No Docker required**: Single Bun process serving the AWS gateway, `/__bunsai/*` management API, and `/__dashboard/` React 19 UI on one port.
- **146 AWS services across all 5 wire protocols**: Covers `json` (74), `rest-json` (56), `query` (11), `rest-xml` (4), and `ec2` (1).
- **Verified by automated tests**: Backed by 551 E2E test files and 40 multi-service scenario tests.
- **In-memory state snapshots**: Save and restore emulator state via `/__bunsai/*` endpoints for fast test isolation.
- **Live request inspection**: Stream incoming AWS API calls over SSE or browse them in `/__dashboard/`.

| Protocol    | Emulated services |
| ----------- | ----------------- |
| `json`      | 74                |
| `rest-json` | 56                |
| `query`     | 11                |
| `rest-xml`  | 4                 |
| `ec2`       | 1                 |
| **Total**   | **146**           |

## Documentation

- [docs/reference.md](docs/reference.md): CLI flags, environment variables, `/__bunsai/*` management endpoints, snapshot workflows, and SDK configuration.
- [STATUS.md](STATUS.md): Full service matrix, protocol breakdown, and test coverage status across all 146 services.

## License

Licensed under the [Apache License 2.0](LICENSE).
