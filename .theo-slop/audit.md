# Stage 1 audit

At `6a67598ef0f7f09721ad0279278015f2081b39fb` the review found **five runtime issues and six test issues**. All eleven remain open for independent verification. The audit changes no behavior. [Structured evidence](audit.json) includes locations, reproduction steps, observed output and checks for each finding.

## Runtime

| ID  | Observation                                                                                                           | Stage 2 check                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| R01 | An ephemeral listener on 43821 advertised an SQS queue on port 0.                                                     | Compare returned URLs with the bound port.                                         |
| R02 | One S3 request rendered as two calls. Changing region left both S3 and SQS counts unchanged.                          | Compare service cards with the scoped log and its unused per-service call counter. |
| R03 | Glue writes a running workflow record. Listing ignores it and getting always reports completion, even after stopping. | Track one generated run ID across start, list, get and stop.                       |
| R04 | Two accepted workflow and run ID pairs map to the same property key.                                                  | Verify isolation when either field contains a colon.                               |
| R05 | Recreating a deleted workflow exposes its prior run properties.                                                       | Confirm retention semantics and ownership before cleanup.                          |

## Tests

| ID  | Observation                                                                            | Stage 2 check                                                                    |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| T01 | Java setup probes the interpreter and assumes the compiler exists.                     | Compare the JRE baseline with the JDK control in [baseline.json](baseline.json). |
| T02 | KMS fidelity and operations suites contain matching callbacks and equivalent fixtures. | Preserve one copy of the 32-byte round trip.                                     |
| T03 | The SQS cleanup assertion passes even when no queue is found.                          | Preserve teardown and check its effect.                                          |
| T04 | MediaConvert spends 31 seconds waiting for a timestamp comparison.                     | Advance an isolated clock and keep the 409 check.                                |
| T05 | Six SNS filter drains each wait a second after delivery.                               | Use immediate receives for these already delivered messages.                     |
| T06 | The Glue property round trip ends after the write.                                     | Read the same pair and assert the value.                                         |

## Evidence and limits

- Scanned test callbacks for matching bodies, missing checks, constant assertions and waits. Reviewed fixtures and call paths before classifying findings. Excluded victim child delays, including the Lambda timeout handler. A successful SDK call can itself be a useful assertion.
- Knip exited 0 with one configuration hint for the dashboard dev-server entry. No file deletion is supported by that hint. R02 and R03 identify redundant work within live code.
- The [API inventory](api-surface.before.txt) covers package entry points, routes and registered operation keys. The [CI timings](ci-wins.md) include the two test waits above. Count those seconds only once.
- The [performance measurements](10wh.md) cover service counts and dispatch. The CLI only scans its argument list and delegates startup. No separate CLI, parser or memory speedup is claimed. AWS parity across the full registry remains unverified.
