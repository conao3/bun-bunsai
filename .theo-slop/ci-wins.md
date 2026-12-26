# CI execution time

[CI run 51912281050](https://github.com/conao3/bun-bunsai/actions/runs/51912281050/job/160500100809) at the pinned revision ran 4,656 tests in 118.71 s. The two test changes below would remove about **37 s of intentional waiting** from this job (31% of its test step). The third would save about **1.08 s per release**. These estimates use time inside running jobs. Queue time, job startup and overlap between jobs are excluded. They are estimates pending a changed CI run.

| Where                                | Evidence                                                                                                                                                                                                             | Estimated saving |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------: |
| ci.yml:32, MediaConvert (T04)        | CancelJob on a complete job took 31.00785 s. Job status reads the clock on demand. Advance the clock in an isolated test and restore it on exit.                                                                     |             31 s |
| ci.yml:32, SNS filter policies (T05) | The five tests took 1.01302, 1.00912, 1.01144, 1.00969 and 2.01641 s. Each of six drains ends on a one-second empty receive after awaited delivery. Set the wait to zero here and keep dedicated long-poll coverage. |              6 s |
| release.yml:72-74, check             | Terraform setup has no downstream consumer in the version, build, package or bundle steps. Remove only this setup step.                                                                                              |     about 1.08 s |

[Release run 49979649902](https://github.com/conao3/bun-bunsai/actions/runs/49979649902/job/154057418415) shows Terraform setup starting at 04:57:22.670322 UTC and Bun setup at 04:57:23.747694 UTC, a 1.077372 s interval including step handoff. This earlier release used the same check job. CI terraform-smoke still needs Terraform. Removing the release action in a later stage would require regenerating actions.lock for that workflow. This audit changes no workflows or locks.

## Other checks

- Both workflows have concurrency groups. Pull requests cancel superseded work. All four CI jobs have 20-minute timeouts. Release jobs have 60, 10, 30, 30 and 10 minutes in file order. Neither workflow forces a single build worker.
- No explicit Bun package cache. The frozen installs reported 3.26 s (test), 2.32 s (lint), 2.25 s (terraform-smoke) and 2.53 s (cli-smoke). The 10.36 aggregate runner seconds are an upper limit before cache restore, save and linking costs. No cache saving counted.
- The CI bundle checks compilation after tests. Release checks a bumped revision and builds two different native targets. No identical build repeated within a job. No trigger or publication changes proposed.
