import os
import re
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from uuid import UUID

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

DB = Path(os.environ.get("WORKUNMUTE_DB", "data/workunmute.sqlite3"))

@contextmanager
def database():
    connection = sqlite3.connect(DB)
    connection.row_factory = sqlite3.Row
    try:
        with connection:
            yield connection
    finally:
        connection.close()

@asynccontextmanager
async def lifespan(_app):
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
    yield

app = FastAPI(title="WorkUnmute", lifespan=lifespan)
COLUMNS = "id, title, worker, completed"

class Transcript(BaseModel):
    text: str = Field(max_length=300)

class Assignment(BaseModel):
    request_id: UUID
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
def interpret(transcript: Transcript):
    phrase = " ".join(transcript.text.split()).strip(" .!?।")
    for pattern in ASSIGN:
        match = re.fullmatch(pattern, phrase, re.IGNORECASE)
        if match:
            fields = match.groupdict()
            if len(fields["title"]) <= 140 and len(fields["worker"]) <= 60:
                return {"action": "assign", **fields}
    completion_phrase = phrase.translate(DIGITS)
    for pattern in COMPLETE:
        match = re.fullmatch(pattern, completion_phrase, re.IGNORECASE)
        if match:
            task_id = int(match[1])
            if not 0 < task_id <= MAX_TASK_ID:
                raise HTTPException(404, "That task number was not found.")
            with database() as db:
                task = db.execute(
                    f"SELECT {COLUMNS} FROM tasks WHERE id = ?", (task_id,)
                ).fetchone()
            if task is None:
                raise HTTPException(404, "That task number was not found.")
            return {"action": "complete", "task": dict(task)}
    raise HTTPException(422, "Try “Assign restock shelf to Meera” or “Task 1 done”.")

@app.get("/api/tasks")
def tasks():
    with database() as db:
        return [dict(row) for row in db.execute(f"SELECT {COLUMNS} FROM tasks ORDER BY id DESC")]

@app.post("/api/tasks", status_code=201)
def assign(assignment: Assignment):
    title, worker = assignment.title.strip(), assignment.worker.strip()
    if not title or not worker:
        raise HTTPException(422, "Enter a task and a worker.")
    request_id = str(assignment.request_id)
    with database() as db:
        db.execute(
            "INSERT INTO tasks (request_id, title, worker) VALUES (?, ?, ?) "
            "ON CONFLICT(request_id) DO NOTHING",
            (request_id, title, worker),
        )
        task = db.execute(
            f"SELECT {COLUMNS} FROM tasks WHERE request_id = ?", (request_id,)
        ).fetchone()
        if (task["title"], task["worker"]) != (title, worker):
            raise HTTPException(409, "That request ID already belongs to a different task.")
        return dict(task)

@app.put("/api/tasks/{task_id}/complete")
def complete(task_id: int):
    if not 0 < task_id <= MAX_TASK_ID:
        raise HTTPException(404, "That task number was not found.")
    with database() as db:
        db.execute("UPDATE tasks SET completed = 1 WHERE id = ?", (task_id,))
        task = db.execute(f"SELECT {COLUMNS} FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if task is None:
            raise HTTPException(404, "That task number was not found.")
        return dict(task)

if Path("dist").is_dir():
    app.mount("/", StaticFiles(directory="dist", html=True))
