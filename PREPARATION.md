# WorkUnmute end-to-end preparation plan

Goal: deliver a reproducible local prototype and a demo package for the task assignment and completion workflow. Use fictional data throughout.

| Step | Deliverable and acceptance check | Status |
| --- | --- | --- |
| 1 | Public source, README, example environment, Docker Compose, and one functioning workflow | Done |
| 2 | Repeatable release verification. Check build, API, browser assignment and completion, cancellation, recognition failure, and persistence | Local API and Chromium tests passed. Docker image built. Startup retry fix awaiting CI verification |
| 3 | Record a walkthrough under three minutes covering the problem, workflow, proof of persistence, and limitations | 76 seconds, playback verified |
| 4 | Prepare and validate a PDF deck under 30 pages and 10 MB | Six pages, 93 KB, reviewed |
| 5 | Verify GitHub head and collect the source, deck, and demo in the handoff | Pending |

Use this file at each integration checkpoint. Record actual results, distinguish simulated speech from live microphone checks, and identify any environment-dependent step that remains. The demo uses the local task board. Shift handovers, wage records, shared sync, and production authentication are outside this release.
