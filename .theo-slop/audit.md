# Stage 1 audit

Nine findings await independent verification. The API snapshot lists 10,040 registered handlers across 146 registry bindings with 139 distinct service names. It records routing and shape names, without claiming equivalent behavior to AWS. This review sampled implementations and compared test bodies across the suite.

1. **A1. MediaConvert pagination** can trap consumers on page one. The model accepts a continuation token on StartJobsQuery. The handler loses it before the result lookup. The two-job reproduction in audit.json exercises handlers directly.
2. **A2. Java test setup** assumes the runtime probe guarantees compiler availability. The initial failure was reproducible from the missing executable. See baseline.json for the host adjustment.
3. **A3 through A5. Redundancy** covers duplicate Config validation, a repeated KMS round trip and a constant SQS cleanup assertion. Preserve both public Config operations and the cleanup behavior. No standalone dead export was established.
4. **A6 through A9. Test duration** includes 51.5 seconds of explicit waits for state calculated on read. In isolated processes a clock advance preserved all 174 assertions. Scope any eventual clock changes to the tests and restore in a finally block. Recheck the full suite for clock leakage. No child process or timeout victim is included.

The structured record contains source references, observations and checks for Stage 2. No source, tests, workflows or dependency metadata changed.
