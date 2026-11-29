# WorkUnmute end-to-end preparation plan

Goal: deliver a reproducible local prototype and a demo package for the task assignment and completion workflow. Use fictional data throughout.

| Step | Deliverable and acceptance check | Status |
| --- | --- | --- |
| 1 | Public source, README, example environment, Docker Compose, and one functioning workflow | Done |
| 2 | Repeatable release verification. Check build, API, browser assignment and completion, cancellation, recognition failure, and persistence | API and Chromium passed. Docker build, workflow, and restart passed in [CI run 2](https://github.com/nivasthumma/workunmute/actions/runs/46114897716) |
| 3 | Record a walkthrough under three minutes covering the problem, workflow, proof of persistence, and limitations | 76 seconds, playback verified |
| 4 | Prepare and validate a PDF deck under 30 pages and 10 MB | Six pages, 93 KB, reviewed |
| 5 | Verify GitHub head and collect the source, deck, and demo in the handoff | Source and tests published. Deck and MP4 validated for handoff |

Use this file at each integration checkpoint. Record actual results, distinguish simulated speech from live microphone checks, and identify any environment-dependent step that remains. The demo uses the local task board. Shift handovers, wage records, shared sync, and production authentication are outside this release.

## Release evidence

The first container run hit a connection reset before Uvicorn was ready. The retry update handled that startup condition and the next run passed, including SQLite persistence after a container restart. Chromium verified the user flow using simulated speech, including microphone refusal and explicit confirmation. Physical microphone performance remains unmeasured.

The independent handoff includes a six-page PDF and a 76-second captioned MP4.

## Interface refresh

The updated workspace pairs a voice desk with a searchable task board, status filters, and live task totals. Mobile and desktop Chromium checks passed for layout, search, filtering, example entry, and task confirmation with simulated speech.

## Shared board groundwork

Open boards refresh assignments and completions from the same server automatically. This prototype still requires team sign-in and per-user authorization before sharing a deployment with real teams.

## Team pilot milestone

Add sign-in to the shared board, retain existing local demo and voice modes, and verify authorization on both task reads and writes. Use fictional supervisors, workers, and task descriptions during tests. Shift handovers, wage records, offline write sync, and a hosted production pilot remain separate milestones.

The local team pilot passed the two-profile assignment and completion flow in Chromium. API tests cover unauthenticated access, supervisor and worker permissions, and session revocation on sign-out. The public demo recording predates this update.

## Team workflow completion

The pilot includes participant-only shift handovers with acknowledgment, worker-private wage records with corrections, and an open-tab queue for confirmed task writes. Chromium verified that assignments and completions queued during disconnection replayed after reconnect and survived reload once saved. API tests cover isolation, duplicate retries, and restart persistence. The backup command created an integrity-checked snapshot, recovered the expected sample record, and refused to overwrite an existing snapshot.

The existing recording and PDF describe an earlier build. A hosted pilot and live tests on physical devices remain separate from these local release checks.
