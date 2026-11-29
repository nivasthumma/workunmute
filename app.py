import io
import logging
import os
import re
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import date
from functools import lru_cache
from pathlib import Path
from threading import Lock
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from team_auth import Member, load_team_auth, member_key, require_member, require_supervisor
from team_auth import router as team_router
from team_records import create_team_records_router, initialize_records

DB = Path(os.environ.get("WORKUNMUTE_DB", "data/workunmute.sqlite3"))

@contextmanager
def database():
    connection = sqlite3.connect(DB)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.create_function("member_key", 1, member_key, deterministic=True)
    try:
        with connection:
            yield connection
    finally:
        connection.close()

@asynccontextmanager
async def lifespan(_app):
    _app.state.team = load_team_auth()
    DB.parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY,
                request_id TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                worker TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 0
            )
        """)
        db.execute("BEGIN IMMEDIATE")
        if "due_date" not in {row["name"] for row in db.execute("PRAGMA table_info(tasks)")}:
            db.execute("ALTER TABLE tasks ADD COLUMN due_date TEXT")
        initialize_records(db)
    yield

app = FastAPI(title="WorkUnmute", lifespan=lifespan)
app.include_router(team_router)
app.include_router(create_team_records_router(database))

@app.middleware("http")
async def private_team_responses(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/") and request.app.state.team.enabled:
        response.headers["Cache-Control"] = "no-store"
    return response


COLUMNS = "id, title, worker, completed, due_date"


def task_visibility(member):
    if member is not None and member.role == "worker":
        return "member_key(worker) = ?", (member_key(member.name),)
    return "1", ()


class Transcript(BaseModel):
    text: str = Field(max_length=300)

class Assignment(BaseModel):
    request_id: UUID
    due_date: date | None = None
    title: str = Field(min_length=1, max_length=140)
    worker: str = Field(min_length=1, max_length=60)

ASSIGN = (
    r"(?:please )?assign (?P<title>.+?) to (?P<worker>.+?)(?: please)?",
    r"(?P<worker>.+?) को (?P<title>.+?) (?:का काम )?(?:दो|दीजिए|assign करो)",
    r"(?P<worker>.+?) కి (?P<title>.+?) (?:పని )?(?:ఇవ్వండి|assign చేయండి)",
)
COMPLETE = (
    r"(?:please )?(?:mark )?task (\d{1,19}) (?:as )?(?:done|complete|completed)",
    r"(?:i )?(?:finished|completed) task (\d{1,19})",
    r"(?:task|काम|పని) (\d{1,19}) (?:हो गया|पूरा हुआ|పూర్తయింది|done అయింది)",
)
DIGITS = str.maketrans("०१२३४५६७८९౦౧౨౩౪౫౬౭౮౯", "01234567890123456789")
MAX_TASK_ID = 2**63 - 1

@app.post("/api/interpret")
def interpret(transcript: Transcript, member: Member | None = Depends(require_member)):
    phrase = " ".join(transcript.text.split()).strip(" .!?।")
    for pattern in ASSIGN:
        match = re.fullmatch(pattern, phrase, re.IGNORECASE)
        if match:
            fields = match.groupdict()
            if len(fields["title"]) <= 140 and len(fields["worker"]) <= 60:
                require_supervisor(member)
                return {"action": "assign", **fields}
    completion_phrase = phrase.translate(DIGITS)
    for pattern in COMPLETE:
        match = re.fullmatch(pattern, completion_phrase, re.IGNORECASE)
        if match:
            task_id = int(match[1])
            if not 0 < task_id <= MAX_TASK_ID:
                raise HTTPException(404, "That task number was not found.")
            visibility, args = task_visibility(member)
            with database() as db:
                task = db.execute(
                    f"SELECT {COLUMNS} FROM tasks WHERE id = ? AND {visibility}",
                    (task_id, *args),
                ).fetchone()
            if task is None:
                raise HTTPException(404, "That task number was not found.")
            return {"action": "complete", "task": dict(task)}
    raise HTTPException(422, "Try “Assign restock shelf to Meera” or “Task 1 done”.")

@app.get("/api/tasks")
def tasks(member: Member | None = Depends(require_member)):
    visibility, args = task_visibility(member)
    with database() as db:
        records = db.execute(f"SELECT {COLUMNS} FROM tasks WHERE {visibility} ORDER BY id DESC", args)
        return [dict(row) for row in records]

@app.post("/api/tasks", status_code=201)
def assign(assignment: Assignment, member: Member | None = Depends(require_member)):
    require_supervisor(member)
    title, worker = assignment.title.strip(), assignment.worker.strip()
    if not title or not worker:
        raise HTTPException(422, "Enter a task and a worker.")
    request_id = str(assignment.request_id)
    due_date = assignment.due_date.isoformat() if assignment.due_date else None
    with database() as db:
        db.execute(
            "INSERT INTO tasks (request_id, title, worker, due_date) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(request_id) DO NOTHING",
            (request_id, title, worker, due_date),
        )
        task = db.execute(
            f"SELECT {COLUMNS} FROM tasks WHERE request_id = ?", (request_id,)
        ).fetchone()
        if (task["title"], task["worker"], task["due_date"]) != (title, worker, due_date):
            raise HTTPException(409, "That request ID already belongs to a different task.")
        return dict(task)

@app.put("/api/tasks/{task_id}/complete")
def complete(task_id: int, member: Member | None = Depends(require_member)):
    if not 0 < task_id <= MAX_TASK_ID:
        raise HTTPException(404, "That task number was not found.")
    visibility, args = task_visibility(member)
    with database() as db:
        task = db.execute(
            f"UPDATE tasks SET completed = 1 WHERE id = ? AND {visibility} RETURNING {COLUMNS}",
            (task_id, *args),
        ).fetchone()
        if task is None:
            raise HTTPException(404, "That task number was not found.")
        return dict(task)

VOICE_MODEL = os.environ.get("WORKUNMUTE_VOICE_MODEL")
VOICE_LANGUAGES = {"en-IN": "en", "hi-IN": "hi", "te-IN": "te"}
VOICE_LOCK = Lock()
MAX_AUDIO_BYTES = 2 * 1024 * 1024

@app.get("/api/voice")
def voice_status():
    return {"local": bool(VOICE_MODEL)}

@lru_cache(maxsize=1)
def local_voice_model():
    from faster_whisper import WhisperModel

    if not VOICE_MODEL or not Path(VOICE_MODEL).is_dir():
        raise RuntimeError("WORKUNMUTE_VOICE_MODEL must point to a local model directory")
    return WhisperModel(VOICE_MODEL, device="cpu", compute_type="int8", local_files_only=True)

def transcribe_recording(audio, language):
    with VOICE_LOCK:
        model = local_voice_model()
        segments, _ = model.transcribe(io.BytesIO(audio), language=language, beam_size=1, vad_filter=True)
        return " ".join(segment.text.strip() for segment in segments).strip()

@app.post("/api/voice/transcribe", dependencies=[Depends(require_member)])
async def local_transcription(request: Request, language: str):
    if not VOICE_MODEL:
        raise HTTPException(503, "Local transcription is disabled. See the WorkUnmute setup instructions.")
    if language not in VOICE_LANGUAGES:
        raise HTTPException(422, "Choose a supported voice language.")
    media_type = request.headers.get("content-type", "").split(";")[0]
    if media_type not in {"audio/webm", "audio/ogg", "audio/mp4"}:
        raise HTTPException(415, "Unsupported recording format.")
    recording = bytearray()
    async for chunk in request.stream():
        if len(recording) + len(chunk) > MAX_AUDIO_BYTES:
            raise HTTPException(413, "Recording is too large. Try a shorter request.")
        recording.extend(chunk)
    if not recording:
        raise HTTPException(422, "No audio was recorded. Try again.")
    try:
        text = await run_in_threadpool(transcribe_recording, recording, VOICE_LANGUAGES[language])
    except Exception:
        logging.getLogger(__name__).exception("Local transcription failed")
        raise HTTPException(503, "Local transcription failed. Check the WorkUnmute server log.")
    if not text:
        raise HTTPException(422, "No speech was detected. Try again.")
    if len(text) > 300:
        raise HTTPException(422, "The transcript is too long. Try a shorter request.")
    return {"text": text}

if Path("dist").is_dir():
    app.mount("/", StaticFiles(directory="dist", html=True))
