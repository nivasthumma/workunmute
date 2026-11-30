# WorkUnmute

Assign work by voice, and see it done on a shared board. WorkUnmute is a voice-first task board for India's frontline retail teams. It works in Indian English, Hindi and Telugu. Theme: Livelihoods and small business.

## Quick start (for judges)

1. Run `docker compose up --build`, then open http://localhost:8000. No `.env` file and no API keys are needed.
2. Click **Use microphone** and say “Assign restock shelf to Meera”, then click **Stop microphone**. Or click **Try an example**, or type it.
3. Click **Review request**, then **Confirm**, or click **Answer by voice** and say “confirm”. The task appears on the board.
4. Say or type “Task 1 done”, then review and confirm. The task is marked complete.

Voice runs on Whisper inside the browser by default. The first use downloads about 100 MB once: the 77 MB speech model from Hugging Face plus a 27 MB runtime that the app serves itself. The voice desk shows the download progress. Hindi and Telugu use the browser's speech service first, which works best in Chrome or Edge. Typing always works.

**Live demo:** https://workunmute.vercel.app. The sign-in page lists the public demo codes for a supervisor (Kiran) and a worker (Meera). Open the two roles in separate browser profiles to see a task move from one board to the other. Use fictional data only.

## Run locally

With Docker Compose, run `docker compose up --build` and open http://localhost:8000. No `.env` file or API keys are needed; optionally copy `.env.example` to `.env` to change the port. Compose publishes the port on all interfaces, so use fictional data on shared networks. SQLite data lives in the Compose volume.

Without Docker, use Node 20.19+ or 22.12+ and Python 3.10+. Run `npm ci`, `npm run build`, `python -m pip install -r requirements.txt`, then `python -m uvicorn app:app` from the repository root. Local data lives under `data/`.

## Try the first workflow

1. Choose a voice language and click **Use microphone**, or type the same example in the request field.
2. Try “Assign restock shelf to Meera”, “मीरा को शेल्फ भरने का काम दो”, or “మీరా కి షెల్ఫ్ నింపే పని ఇవ్వండి”.
3. Edit the transcript if needed, review the proposed assignment, then select **Confirm**. You can also select **Answer by voice** and say the reply shown in your selected language.
4. Use the task number in “Task 1 done” or choose **Mark complete** from the board and confirm.
5. Reload to see the completed task persist.

Commands are understood by phrase matching in Indian English, Hindi, and Telugu, including phrases that mix English with Hindi or Telugu. Spoken task numbers such as “task two” work, and names spoken in another script, such as मीरा or మీరా, match the team member Meera. If the proposed action is wrong, select **Cancel or edit** and correct the transcript before reviewing it again. Whisper runs on the device. Browser speech recognition may use an online service. Accuracy can vary with device, language, accent, and noise, so typed requests always work as a fallback. Without team access codes, the app runs as a single-device board with no accounts. Team mode, described below, adds supervisor and worker roles, shift handovers and a private wage log. Use sample tasks and fictional worker names.

## Verify the prototype

After building the frontend, install the test dependencies with `python -m pip install -r tests/requirements.txt`. Run `python -m unittest discover -s tests -v` for API tests. For the browser smoke test, run `python -m playwright install chromium` and then `python -m tests.browser_smoke`. The browser check simulates speech recognition and uses a temporary SQLite database.

The [preparation plan](PREPARATION.md) tracks the release evidence. GitHub Actions builds the Docker Compose service and checks assignment, completion, and persistence after restart.


## Local speech-to-text on Windows

This optional mode transcribes recordings on the same computer as the WorkUnmute server. Use Python 3.10–3.12. Stop Uvicorn first, then run these commands from the project folder in the same PowerShell window:

```powershell
python -m pip install -r requirements.txt -r requirements-voice.txt
python -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-base', local_dir='data/voice-model')"
$env:WORKUNMUTE_VOICE_MODEL = (Resolve-Path .\data\voice-model).Path
npm.cmd run build
python -m uvicorn app:app
```

Installation and the one-time multilingual model download need internet access. Transcription uses the downloaded model and needs no network connection. Keep the server bound to localhost so that recordings stay on your laptop. Model and language support do not guarantee accurate transcription for every accent or phrase.

Refresh http://localhost:8000, click **Use microphone**, speak, then click **Stop microphone**. Edit the result if needed, then review and confirm with the buttons. The browser posts the audio to the local app, which processes it in memory and does not save the recording. Local mode uses the confirmation buttons. The browser speech mode remains available when local transcription is disabled.

## Team pilot mode

For a fictional demo with one-click supervisor and worker sign-in, set `WORKUNMUTE_LOCAL_DEMO=1` and `WORKUNMUTE_DB=data/local-demo.sqlite3` before starting Uvicorn on `127.0.0.1`. Use a separate database for the demo and leave `WORKUNMUTE_TEAM_CODES` unset. Open a private browser window to try the second role in parallel.

The board can require access codes for a single team. Supervisors can assign and complete tasks. Workers can view and complete tasks assigned to their configured name. Existing assignments are matched by name, regardless of case. Use fictional records for demos.

To try two roles on Windows, stop the server and run this in PowerShell from the project folder:

```powershell
$supervisor = python -c "import secrets; print(secrets.token_urlsafe(32))"
$worker = python -c "import secrets; print(secrets.token_urlsafe(32))"
$env:WORKUNMUTE_TEAM_CODES = @{
    $supervisor = @{ name = "Supervisor"; role = "supervisor" }
    $worker = @{ name = "Meera"; role = "worker" }
} | ConvertTo-Json -Compress
npm.cmd run build
python -m uvicorn app:app
```

At [localhost:8000](http://localhost:8000), enter the value of `$supervisor` in one browser profile and `$worker` in a separate profile. Assign a task to Meera from the supervisor board, then complete it from the worker board. Keep these codes private and clear them from the shell when finished. Set `WORKUNMUTE_TEAM_CODES` in the same shell each time you enable the pilot. Without the variable, the board runs as the existing single-device demo.

This pilot uses server-configured access codes for one team. For a deployment beyond localhost, use HTTPS with `WORKUNMUTE_TEAM_SECURE_COOKIE=true` and provide a production identity and account recovery flow before using real workforce data.

### Hosted demo on Vercel

The Vercel build serves the Vite frontend and FastAPI on the same origin. Link a Postgres database and configure `DATABASE_URL`, private `WORKUNMUTE_TEAM_CODES`, and `WORKUNMUTE_TEAM_SECURE_COOKIE=true` in the deployment environment. Hosted records and sessions use Postgres. The local Docker workflow uses SQLite without these variables.

Use fictional demo data. Voice input uses Whisper by default: the local Python model when the server has one configured, otherwise Whisper running in the browser. The first browser Whisper run downloads a model, then transcribes the audio on the device. If Whisper cannot load or run, the voice desk switches to browser speech recognition, and **Use browser speech instead** switches manually. Typed entry always works. The optional Python speech model and one-click local sign-in are for localhost.

Set `WORKUNMUTE_PUBLIC_DEMO=1` to show public demo access codes on the hosted sign-in page. Public demo records and sessions live in a separate Postgres schema. Everyone using the public accounts shares those demo records, so use fictional data only.

## Handovers, wage records, and offline task updates

In team mode, send a handover to another member. Only the sender and recipient can see it, and the recipient can acknowledge it. Workers can record their own wage amounts and correct an entry with a reason and a history of changes. These are personal records, separate from payroll. Use fictional entries in the pilot.

If a task confirmation cannot reach the server, WorkUnmute queues it in the current tab and retries when the server returns. You can also open a completion review from a task already visible in the board while disconnected. Keep the tab open and stay signed in until it syncs. Reloading or ending the session clears the queue. Text interpretation, handovers, and wage changes need the server.

## Back up and verify a restore

Run `python scripts/backup.py data/workunmute.sqlite3 workunmute-backup.sqlite3` from the project directory, substituting the configured database path when needed. The command takes a consistent SQLite snapshot and refuses to overwrite an existing file. Keep backups containing worker records private.

To verify a restore, start another localhost instance on a different port with `WORKUNMUTE_DB` set to a separate copy of the snapshot. Retain the team configuration when checking a team snapshot. Check that the expected records appear before using the copy as the active database.

## Follow up on open work

Use **Due today** to see unfinished tasks due on your local calendar date. On the supervisor board, use **Assignee** when multiple workers have tasks. You can combine it with the status filter and task search.

Add an optional due date while confirming a new assignment. The Overdue filter shows unfinished tasks whose due date has passed in the viewer’s local calendar. The handover panel counts incoming notes awaiting your acknowledgment. Use Refresh handovers to check for incoming updates.
