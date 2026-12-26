# Independent disproof at 2b8baf3b6f86

**9 survived, 0 disproved, 0 vetoed.** The snapshot has 10,040 handlers, 146 bindings and 139 service names. Preserve every route, shape and export. Counts cover audit.json only. The separate benchmark qualifies independently. Exclude the install cache proposal because the local warm-install measurements omit hosted transfer and extraction costs.

## Audit findings

### A1 MediaConvert pagination (survived)

The SDK test at mediaconvert.test.ts:317 uses an empty query. I created two distinct jobs through startApp and sent MaxResults 1 twice, feeding the returned MQ== into the second StartJobsQuery. Both result calls returned the same first ID and MQ==. The model explicitly accepts nextToken. The stored query drops it and the result handler supplies undefined. Carry the token through both operations and verify a different final ID with no further token.

### A2 Java fixture prerequisites (survived)

The adapter in lambda/runtime/adapters/java.ts:260 probes Java and its version. With java and zip available but no javac, the unchanged test failed with ENOENT at line 54 before exitCode could be read. Check both build tools before setup and explicitly skip unavailable prerequisites. Preserve real compilation failures, the runtime contract and the 60 second invocation timeout.

### A3 Config expression validation (survived)

Direct calls to both operations produced the same required-expression error for missing input, the same SELECT error for INVALID and identical empty results for SELECT id. The two complete validation blocks duplicate both 400 responses. Limit sharing to that private validation. Keep separate operation registrations at config.ts:1907-1908, aggregate input semantics and model validation. The SDK test at config.test.ts:739 expects ValidationException for an empty string before handler validation.

### A4 Repeated KMS round trip (survived)

Only the titles differ. Both use a fresh key, the same region and in-process client, a 32-byte request and three identical checks. Removing only kms-ops lines 162-180 in memory left both suites passing. Fidelity pagination creates three keys itself at line 220. Keep the fidelity case and both SDK operations. Remove the now unused ops import only.

### A5 SQS cleanup assertion (survived)

The awaited SDK calls can fail, but a missing URL skips deletion and the constant assertion cannot detect a successful no-op. ListQueues filters by prefix and DeleteQueue removes the exact store key (sqs.ts:445,494). Retain cleanup and error propagation. Match exact names and check absence after deletion instead of counting a constant as coverage.

### A6 MediaConvert completion (survived)

jobStatus reads whole seconds since creation, reaching COMPLETE at 30. Advance 31 seconds after creation. Preserve the COMPLETE assertion and rejected CancelJob. The wait precedes cancellation and no child is running.

### A7 SageMaker endpoints (survived)

endpointEffectiveStatus compares whole seconds with a two-second threshold using CreationTime for Creating and LastModifiedTime for Updating. Advance 2500 ms at each of three sites, including readiness before update. Keep both intermediate states and InService checks.

### A8 EC2 lifecycle (survived)

instanceState reads launch, stop and termination timestamps with one-second thresholds. Freeze before launch to keep pending deterministic. Advance 1100 ms at each of five sites. Retain stopped and running filters and the default exclusion versus explicit inclusion of terminated instances.

### A9 CodeDeploy status (survived)

computeDeploymentStatus uses elapsed milliseconds and a stoppedAt override. Advance 1500 ms on the first deployment for InProgress and 6000 ms after creating the second for Succeeded. Keep Created, Stopped and both rejected stops. Neither timer belongs to a process being stopped.

## Verification and CI

With the repeated KMS case omitted in memory, both KMS files plus Config, SQS con2011 and unified dispatch passed 76 tests and 206 assertions.

The four files use the in-process harness. None of the eleven delays keeps a timeout or cancellation victim alive. An in-memory Bun 1.5.0 trial froze time at test entry, replaced just the waits with setSystemTime(Date.now() + delay) and reset time after each test. Together they passed 38 tests and 174 assertions in 0.680 seconds. Scope changes to affected tests and always restore time, including on failure. The 51.5 seconds are explicit delays in the CI test job. Isolated medians from baseline.json do not establish a hosted critical-path saving. No full-suite rerun or workflow change.

## Separate performance result

GET /__bunsai/services survived on the populated fixture only. I reran 10wh.md on Bun 1.5.0 with alternating AB and BA order after warmup. All responses matched byte for byte across 12 pairs of three-call batches with 139,000 visible keys and 500 log entries. The geometric mean was 9.666x with a 95% paired log-t lower endpoint of 8.579x. The dispatch test checks only HTTP status. Preserve dashboard api.ts and aggregateServices.ts consumers by keeping registry order, duplicate names, zero counts and call counts. Count visible keys once per request by scope component 3, excluding underscore prefixes exactly as core/state.ts:53-70 does. Keep countResources and enumerateResources exported. No claim for sparse stores. Raw pairs are in disproof.json.
