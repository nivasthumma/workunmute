from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field, StringConstraints

from team_auth import Member, member_key, require_member

RecordId = Annotated[int, Path(gt=0, le=2**63 - 1)]
Money = Annotated[int, Field(strict=True, gt=0, le=1_000_000_000)]
Message = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
HANDOVER_COLUMNS = "id, sender, recipient, message, created_at, acknowledged_at"
WAGE_COLUMNS = "id, work_date, amount_paise, note, created_at"
TIMESTAMP = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"


class HandoverDraft(BaseModel):
    request_id: UUID
    recipient: str = Field(min_length=1, max_length=60)
    message: Message


class WageDraft(BaseModel):
    request_id: UUID
    work_date: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    amount_paise: Money
    note: Note = ""


class WageCorrection(BaseModel):
    request_id: UUID
    amount_paise: Money
    reason: Reason


def initialize_records(db):
    db.executescript(f"""
        CREATE TABLE IF NOT EXISTS handovers (
            id INTEGER PRIMARY KEY,
            sender_key TEXT NOT NULL,
            recipient_key TEXT NOT NULL,
            sender TEXT NOT NULL,
            recipient TEXT NOT NULL,
            message TEXT NOT NULL,
            request_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT ({TIMESTAMP}),
            acknowledged_at TEXT,
            UNIQUE (sender_key, request_id)
        );
        CREATE INDEX IF NOT EXISTS handovers_by_recipient ON handovers (recipient_key);
        CREATE TABLE IF NOT EXISTS wages (
            id INTEGER PRIMARY KEY,
            owner_key TEXT NOT NULL,
            request_id TEXT NOT NULL,
            work_date TEXT NOT NULL,
            original_amount_paise INTEGER NOT NULL CHECK (original_amount_paise BETWEEN 1 AND 1000000000),
            amount_paise INTEGER NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
            note TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT ({TIMESTAMP}),
            UNIQUE (owner_key, request_id)
        );
        CREATE TABLE IF NOT EXISTS wage_corrections (
            id INTEGER PRIMARY KEY,
            wage_id INTEGER NOT NULL REFERENCES wages (id),
            request_id TEXT NOT NULL,
            previous_amount_paise INTEGER NOT NULL,
            amount_paise INTEGER NOT NULL,
            reason TEXT NOT NULL,
            corrected_at TEXT NOT NULL DEFAULT ({TIMESTAMP}),
            UNIQUE (wage_id, request_id)
        );
    """)


def records_member(member: Member | None = Depends(require_member)) -> Member:
    if member is None:
        raise HTTPException(404, "Team mode is disabled.")
    return member


def wage_owner(member: Member = Depends(records_member)) -> str:
    if member.role != "worker":
        raise HTTPException(403, "Wage records are available only to the worker who records them.")
    return member_key(member.name)


def wage_details(db, record):
    corrections = db.execute("""
        SELECT previous_amount_paise, amount_paise, reason, corrected_at
        FROM wage_corrections WHERE wage_id = ? ORDER BY id
    """, (record["id"],))
    return {**dict(record), "corrections": [dict(row) for row in corrections]}


def create_team_records_router(database):
    router = APIRouter(prefix="/api")

    @router.get("/handovers/recipients")
    def recipients(request: Request, member: Member = Depends(records_member)):
        eligible = [candidate for candidate in request.app.state.team.members.values() if candidate != member]
        return sorted(eligible, key=lambda candidate: member_key(candidate.name))

    @router.get("/handovers")
    def handovers(member: Member = Depends(records_member)):
        key = member_key(member.name)
        with database() as db:
            records = db.execute(f"""
                SELECT {HANDOVER_COLUMNS} FROM handovers
                WHERE sender_key = ? OR recipient_key = ? ORDER BY id DESC
            """, (key, key))
            return [dict(row) for row in records]

    @router.post("/handovers", status_code=201)
    def send_handover(draft: HandoverDraft, request: Request, member: Member = Depends(records_member)):
        sender = member_key(member.name)
        recipient = member_key(draft.recipient)
        target = next(
            (candidate for candidate in request.app.state.team.members.values()
             if member_key(candidate.name) == recipient and candidate != member),
            None,
        )
        if target is None:
            raise HTTPException(422, "Choose another team member as the recipient.")

        request_id = str(draft.request_id)
        with database() as db:
            db.execute("""
                INSERT INTO handovers (sender_key, recipient_key, sender, recipient, message, request_id)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(sender_key, request_id) DO NOTHING
            """, (sender, recipient, member.name, target.name, draft.message, request_id))
            row = db.execute(f"""
                SELECT {HANDOVER_COLUMNS}, recipient_key FROM handovers
                WHERE sender_key = ? AND request_id = ?
            """, (sender, request_id)).fetchone()
            record = dict(row)
            if (record.pop("recipient_key"), record["message"]) != (recipient, draft.message):
                raise HTTPException(409, "That request ID already belongs to a different handover.")
            return record

    @router.put("/handovers/{handover_id}/acknowledge")
    def acknowledge(handover_id: RecordId, member: Member = Depends(records_member)):
        with database() as db:
            row = db.execute(f"""
                UPDATE handovers SET acknowledged_at = COALESCE(acknowledged_at, {TIMESTAMP})
                WHERE id = ? AND recipient_key = ?
                RETURNING {HANDOVER_COLUMNS}
            """, (handover_id, member_key(member.name))).fetchone()
            if row is None:
                raise HTTPException(404, "That handover was not found.")
            return dict(row)

    @router.get("/wages")
    def wages(owner: str = Depends(wage_owner)):
        with database() as db:
            records = db.execute(f"""
                SELECT {WAGE_COLUMNS} FROM wages WHERE owner_key = ?
                ORDER BY work_date DESC, id DESC
            """, (owner,))
            return [wage_details(db, row) for row in records]

    @router.post("/wages", status_code=201)
    def record_wage(draft: WageDraft, owner: str = Depends(wage_owner)):
        try:
            work_date = date.fromisoformat(draft.work_date).isoformat()
        except ValueError:
            raise HTTPException(422, "Enter a valid work date.") from None

        request_id = str(draft.request_id)
        with database() as db:
            db.execute("""
                INSERT INTO wages (
                    owner_key, request_id, work_date, original_amount_paise, amount_paise, note
                )
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_key, request_id) DO NOTHING
            """, (owner, request_id, work_date, draft.amount_paise, draft.amount_paise, draft.note))
            row = db.execute(f"""
                SELECT {WAGE_COLUMNS}, original_amount_paise FROM wages
                WHERE owner_key = ? AND request_id = ?
            """, (owner, request_id)).fetchone()
            record = dict(row)
            if (record["work_date"], record.pop("original_amount_paise"), record["note"]) != (
                work_date, draft.amount_paise, draft.note
            ):
                raise HTTPException(409, "That request ID already belongs to a different wage record.")
            return wage_details(db, record)

    @router.post("/wages/{wage_id}/corrections")
    def correct_wage(wage_id: RecordId, draft: WageCorrection, owner: str = Depends(wage_owner)):
        request_id = str(draft.request_id)
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(f"""
                SELECT {WAGE_COLUMNS} FROM wages WHERE id = ? AND owner_key = ?
            """, (wage_id, owner)).fetchone()
            if row is None:
                raise HTTPException(404, "That wage record was not found.")
            prior = db.execute("""
                SELECT amount_paise, reason FROM wage_corrections
                WHERE wage_id = ? AND request_id = ?
            """, (wage_id, request_id)).fetchone()
            if prior is not None:
                if (prior["amount_paise"], prior["reason"]) != (draft.amount_paise, draft.reason):
                    raise HTTPException(409, "That request ID already belongs to a different correction.")
                return wage_details(db, row)
            if row["amount_paise"] == draft.amount_paise:
                raise HTTPException(422, "Enter a different amount for the correction.")
            db.execute("""
                INSERT INTO wage_corrections (wage_id, request_id, previous_amount_paise, amount_paise, reason)
                VALUES (?, ?, ?, ?, ?)
            """, (wage_id, request_id, row["amount_paise"], draft.amount_paise, draft.reason))
            db.execute("UPDATE wages SET amount_paise = ? WHERE id = ?", (draft.amount_paise, wage_id))
            return wage_details(db, {**dict(row), "amount_paise": draft.amount_paise})

    return router
