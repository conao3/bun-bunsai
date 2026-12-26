# CI execution time

## One measured opportunity in ci.yml

The test job runs bun test. Four files spend 51.5 seconds waiting for time-based service state. Summing isolated baseline medians and comparing with one clock trial per file gives **51.644 seconds saved** on this VM. The estimate excludes runner queues, setup and unrelated jobs. The full CI critical path depends on other jobs.

| File under test/e2e  | Baseline median seconds (10 runs) | Clock trial seconds |
| -------------------- | --------------------------------: | ------------------: |
| codedeploy.test.ts   |                           7.75380 |               0.217 |
| ec2-con1869.test.ts  |                           5.85910 |               0.311 |
| mediaconvert.test.ts |                          31.27785 |               0.254 |
| sagemaker.test.ts    |                           7.75755 |               0.222 |

A temporary Bun preload in isolated processes advanced bun:test setSystemTime by each requested delay from Date.now(). It intercepted only the selected Bun.sleep duration per file and, for CodeDeploy, the two test-originating setTimeout calls with callbacks scheduled at zero. All 38 tests and 174 assertions passed. This measures feasibility. Implement scoped clock control with restoration in Stage 2 and rerun the combined suite before relying on the saving. Do not apply a global preload in CI.

## Install cache economics

Four CI jobs install with the frozen lockfile. Release installs in the check job and two binary matrix legs. Neither workflow explicitly caches the dependency store. With Bun 1.5.0 and fresh temporary directories containing the lockfile and three manifests, three cold/warm install pairs took 1.5009/0.1135, 0.9119/0.1225 and 0.8505/0.1575 seconds. Each pair used its own initially empty BUN_INSTALL_CACHE_DIR and separate node_modules trees. Median paired gross saving was 0.7894 seconds per hit, or 3.1576 aggregate CI runner seconds across four hits. Cache transfer and extraction could erase that margin. Exclude this from the win count unless hosted measurements show a net saving.

## Workflow checks

Both workflows specify concurrency and job timeouts. CI cancels superseded PR runs and allows 20 minutes per job. Release serializes dispatches and uses 10 to 60 minute limits. No forced single-job flag was found. CI bundles the server once. The release preflight bundle and two platform-specific compiled binaries serve distinct purposes. No trigger, workflow or action reference change is proposed. No actions.lock refresh is needed.
