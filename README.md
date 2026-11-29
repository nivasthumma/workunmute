# WorkUnmute

A voice-first prototype for assigning and completing tasks on a shared frontline team board.

## Run locally

With Docker Compose, optionally copy `.env.example` to `.env` to customize the port. Run `docker compose up --build` and open http://localhost:8000. SQLite data lives in the Compose volume.

Without Docker, use Node 20.19+ or 22.12+ and Python 3.10+. Run `npm ci`, `npm run build`, `python -m pip install -r requirements.txt`, then `python -m uvicorn app:app` from the repository root. Local data lives under `data/`.

## Try the first workflow

1. Choose a voice language and click **Use microphone**, or type the same example in the request field.
2. Try “Assign restock shelf to Meera”, “मीरा को शेल्फ भरने का काम दो”, or “మీరా కి షెల్ఫ్ నింపే పని ఇవ్వండి”.
3. Edit the transcript if needed, review the proposed assignment, then select **Confirm**. You can also select **Answer by voice** and say the reply shown in your selected language.
4. Use the task number in “Task 1 done” or choose **Mark complete** from the board and confirm.
5. Reload to see the completed task persist.

The first phase uses phrase matching with examples in Indian English, Hindi, and Telugu, including selected phrases that mix English with Hindi or Telugu. If the proposed action is wrong, select **Cancel or edit** and correct the transcript before reviewing it again. Browser speech recognition may use an online service and can vary with device, language, accent, and noise. Use typed requests if voice recognition fails. The app stores task records locally. This is a single-device demo with no accounts or access controls. Use sample tasks and fictional worker names. Shift handovers and wage records are outside this first workflow.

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
