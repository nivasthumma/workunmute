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

## Independent portfolio handoff | 29 November 2026

### Official Round 2 evidence

- The [official FAQ](https://hackos.scaler.com/wispr/#faq) says entrants must be students or working professionals in India aged 18 or older. Solo entrants and teams of up to three are permitted. WorkUnmute is an independent portfolio project.
- The [public schedule](https://hackos.scaler.com/wispr/#rounds) lists a shared problem opening on 27 November 2026, submission on 29 November, and shortlist results on 2 December. An [alternate official page response](https://hackos.scaler.com/wispr/?trk=public_profile__reactions-text#rounds) lists submission on 30 November. The controlling Round 2 date and exact IST cutoff are **unverified**. The registration cutoff printed in the FAQ area is a separate deadline.
- The FAQ says deliverables and judging criteria are shared with each round. No Round 2 brief was supplied, and the [public dashboard response](https://hackos.scaler.com/wispr/dashboard.html) showed the landing page rather than the brief. The exact problem statement, rubric and weights, required deliverables, submission fields, repository and setup requirements, code threshold and counting method, permitted video duration and visibility, and PDF page and size limits are **unverified**.
- The [official theme and FAQ](https://hackos.scaler.com/wispr/) frame the event as creating voice-first tools for India and using Wispr Flow during development with an editor or AI tool of the builder's choice. Any Round 2 minimum usage, evidence, or product integration requirement is **unverified**. WorkUnmute uses browser speech recognition or optional local faster-whisper. It has no Wispr Flow integration, and use of Flow during development was not verified.

### Workflow fit and priorities

The supervisor dictates a task, corrects the editable transcript and confirms the write. A worker completes the assigned task in a separate browser session. The supervisor board polls the same server and reflects completion without a manual reload. Indian English, Hindi and Telugu examples support the public voice-first theme. The scope and scoring fit against the shared Round 2 problem remain unverified. If the brief becomes available, map its mandatory user journey and rubric to the prototype first, then address any required proof of Wispr Flow usage and deliverable gaps before expanding features.

| Provisional benchmark | Portfolio evidence |
| --- | --- |
| Public source and one runnable workflow | [Public GitHub repository](https://github.com/nivasthumma/workunmute). The browser smoke test covers assignment, confirmation, completion in a second session, automatic board refresh and reload persistence. |
| Compose, example environment and setup | Dockerfile, docker-compose.yml, .env.example and README are present. [Verify prototype run 11](https://github.com/nivasthumma/workunmute/actions/runs/46275633515) passed for source revision 1c74d1e. Its workflow validates Compose config and checks assignment, completion and restart persistence. |
| Approximately 300+ original lines | src/main.tsx alone has 758 physical lines at 1c74d1e. This is a size observation. The official method for counting original code is unverified. |
| Demo up to three minutes | The local MP4 uses fictional data and simulated speech recognition. YouTube visibility rules are unverified. |
| PDF up to 30 pages and 10 MB | The local PDF covers the problem, two-role workflow, technical design, evidence and limitations. Official caps are unverified. |

Earlier recording and deck measurements above refer to previous builds.

### Initial portfolio handoff verification

- Source revision: 1c74d1e. The local checkout was fast-forwarded to the published main branch before testing.
- The production frontend build, 10 API tests and the Chromium smoke test passed. The smoke test includes microphone refusal, cancellation before writing, automatic updates across separate browser contexts and reload persistence.
- A second Chromium run used two signed-in roles and a fresh SQLite database. It verified that the edit from cabinet to shelf was reviewed before any write, Meera received the assignment, and Kiran saw completion without reloading. A subsequent reload preserved the result.
- The initial deck had six pages and the initial walkthrough ran 63.96 seconds. The refreshed exports below replace both files.

### Refreshed portfolio handoff

- The assets show source revision `5409759`, including the fixed header and responsive workspace. A signed-in Chromium run verified transcript correction, a due-today assignment, worker confirmation on mobile, automatic supervisor updates, and persistence after reload.
- The local `output/pdf/WorkUnmute-deck.pdf` has 10 pages and is 336,750 bytes. The revised local `output/video/WorkUnmute-demo.mp4` runs 82.32 seconds and is 1,255,221 bytes. The walkthrough uses screenshots from the tested app, captions, slower synthetic narration with pauses between scenes, simulated speech recognition, and fictional records.

### Round 2 checklist supplied by the user

- The supplied checklist calls for a public repository that starts with Compose, exposes the main screen on its mapped port, and starts without secrets or a local `.env`. The public repo maps localhost port 8000 by default and includes `.env.example`. The earlier linked CI run is evidence for the Compose workflow. A fresh Compose run at the latest revision was not performed for this checklist update.
- The checklist asks for about 300 lines of original code written during the hackathon. Physical line counts are available, while qualifying lines and their authorship and timing were not audited.
- The checklist specifies a public or unlisted YouTube demo of at most three minutes. The local MP4 is within that runtime and remains local.
- The checklist calls for text covering the problem and solution, audience and potential size, dependencies and fallbacks, and launch. The revised deck covers each topic with extractable text. The audience figure is an illustrative pilot scenario.
- A hosted live link is optional under the supplied checklist. The exact shared problem statement, judging rubric, cutoff in IST, PDF file caps, and any additional Wispr Flow requirement remain unverified.
