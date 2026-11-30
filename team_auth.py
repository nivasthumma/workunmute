import hashlib
import hmac
import json
import os
import re
import secrets
import time
import unicodedata
from dataclasses import dataclass
from threading import Lock
from typing import Literal
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, SecretStr

COOKIE = "workunmute_team"
SESSION_SECONDS = 8 * 60 * 60
CODE_FORMAT = re.compile(r"[A-Za-z0-9_-]{24,128}")
TOKEN_FORMAT = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_SESSIONS = 256
PUBLIC_DEMO_CODES = {
    "supervisor": "workunmute-demo-supervisor",
    "worker": "workunmute-demo-worker-meera",
}
router = APIRouter(prefix="/api/team")


@dataclass(frozen=True)
class Member:
    name: str
    role: Literal["supervisor", "worker"]


class Login(BaseModel):
    code: SecretStr


class DemoLogin(BaseModel):
    role: Literal["supervisor", "worker"]


def member_key(name: str) -> str:
    return unicodedata.normalize("NFC", " ".join(name.split())).casefold()


class TeamAuth:
    def __init__(self, raw: str | None, secure: bool, database=None):
        self.members: dict[str, Member] = {}
        self.demo_codes: dict[str, str] = {}
        self.public_demo = False
        self.secure = secure
        self.database = database
        self.digest_key = secrets.token_bytes(32)
        self.sessions: dict[str, tuple[Member, float]] = {}
        self.lock = Lock()
        if not raw:
            return

        names = set()
        try:
            records = json.loads(raw, object_pairs_hook=unique_object)
            if not isinstance(records, dict) or not records:
                raise ValueError
            for code, record in records.items():
                if not CODE_FORMAT.fullmatch(code) or len(set(code)) < 8:
                    raise ValueError
                if not isinstance(record, dict) or record.keys() != {"name", "role"}:
                    raise ValueError
                name, role = record["name"], record["role"]
                if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
                    raise ValueError
                if not name.isprintable() or role not in ("supervisor", "worker"):
                    raise ValueError
                key = member_key(name)
                if key in names:
                    raise ValueError
                names.add(key)
                self.members[self.code_digest(code)] = Member(name.strip(), role)
            if not any(member.role == "supervisor" for member in self.members.values()):
                raise ValueError
        except (TypeError, ValueError):
            raise RuntimeError(
                "Invalid WORKUNMUTE_TEAM_CODES. Use distinct member names, URL-safe random "
                "codes of 24 to 128 characters, and at least one supervisor."
            ) from None

    @property
    def enabled(self) -> bool:
        return bool(self.members)

    def code_digest(self, code: str) -> str:
        return hmac.new(self.digest_key, b"code:" + code.encode(), hashlib.sha256).hexdigest()

    def session_key(self, token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    def sign_in(self, code: str, request: Request, response: Response) -> Member:
        if not self.enabled:
            raise HTTPException(404, "Team mode is disabled.")
        if not CODE_FORMAT.fullmatch(code):
            raise HTTPException(401, "That team code is invalid.")
        digest = self.code_digest(code)
        member = self.members.get(digest)
        if member is None:
            raise HTTPException(401, "That team code is invalid.")
        token = secrets.token_urlsafe(32)
        self.revoke(request)
        key = self.session_key(token)
        if self.database:
            now = int(time.time())
            with self.database() as db:
                db.execute("SELECT pg_advisory_xact_lock(64531572)")
                db.execute("DELETE FROM team_sessions WHERE expires <= ?", (now,))
                if db.execute("SELECT COUNT(*) AS total FROM team_sessions").fetchone()["total"] >= MAX_SESSIONS:
                    raise HTTPException(503, "The team board has too many active sessions.")
                db.execute("INSERT INTO team_sessions VALUES (?, ?, ?, ?)",
                           (key, member.name, member.role, now + SESSION_SECONDS))
        else:
            now = time.monotonic()
            with self.lock:
                self.sessions = {key: session for key, session in self.sessions.items() if session[1] > now}
                if len(self.sessions) >= MAX_SESSIONS:
                    raise HTTPException(503, "The team board has too many active sessions.")
                self.sessions[key] = (member, now + SESSION_SECONDS)
        response.set_cookie(
            COOKIE,
            token,
            max_age=SESSION_SECONDS,
            httponly=True,
            secure=self.secure,
            samesite="strict",
            path="/api",
        )
        return member

    def current_member(self, request: Request) -> Member | None:
        token = request.cookies.get(COOKIE, "")
        if not TOKEN_FORMAT.fullmatch(token):
            return None
        key = self.session_key(token)
        if self.database:
            with self.database() as db:
                record = db.execute("SELECT name, role FROM team_sessions WHERE token_hash = ? AND expires > ?",
                                    (key, int(time.time()))).fetchone()
            member = Member(**record) if record else None
            return member if member in self.members.values() else None
        with self.lock:
            session = self.sessions.get(key)
            if session is None:
                return None
            member, expires = session
            if expires <= time.monotonic():
                del self.sessions[key]
                return None
            return member

    def revoke(self, request: Request) -> None:
        token = request.cookies.get(COOKIE, "")
        if TOKEN_FORMAT.fullmatch(token):
            key = self.session_key(token)
            if self.database:
                with self.database() as db:
                    db.execute("DELETE FROM team_sessions WHERE token_hash = ?", (key,))
            else:
                with self.lock:
                    self.sessions.pop(key, None)


def unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def load_team_auth(database=None, *, public_demo=False) -> TeamAuth:
    secure = os.environ.get("WORKUNMUTE_TEAM_SECURE_COOKIE", "false").lower()
    if secure not in {"true", "false", "1", "0"}:
        raise RuntimeError("WORKUNMUTE_TEAM_SECURE_COOKIE must be true, false, 1, or 0.")
    raw = os.environ.get("WORKUNMUTE_TEAM_CODES")
    if public_demo:
        if not database or secure not in {"true", "1"} or os.environ.get("WORKUNMUTE_LOCAL_DEMO") == "1":
            raise RuntimeError("Public demo mode requires an isolated Postgres schema and secure cookies.")
        team = TeamAuth(json.dumps({
            PUBLIC_DEMO_CODES["supervisor"]: {"name": "Kiran", "role": "supervisor"},
            PUBLIC_DEMO_CODES["worker"]: {"name": "Meera", "role": "worker"},
        }), True, database)
        team.public_demo = True
        return team
    if os.environ.get("WORKUNMUTE_LOCAL_DEMO") != "1":
        return TeamAuth(raw, secure in {"true", "1"}, database)
    if raw or database or secure in {"true", "1"}:
        raise RuntimeError("Local demo mode requires a standalone HTTP server without team access codes.")
    demo_codes = {role: secrets.token_urlsafe(32) for role in ("supervisor", "worker")}
    team = TeamAuth(json.dumps({
        demo_codes["supervisor"]: {"name": "Kiran", "role": "supervisor"},
        demo_codes["worker"]: {"name": "Meera", "role": "worker"},
    }), False)
    team.demo_codes = demo_codes
    return team


def local_demo_available(request: Request, team: TeamAuth) -> bool:
    return bool(team.demo_codes and request.client
                and request.client.host in {"127.0.0.1", "::1"}
                and request.url.hostname in {"localhost", "127.0.0.1", "::1"})


def require_member(request: Request) -> Member | None:
    team: TeamAuth = request.app.state.team
    expected = request.headers.get("X-WorkUnmute-Member")
    if not team.enabled:
        if expected:
            raise HTTPException(401, "The team session changed. Sign in again.")
        return None
    member = team.current_member(request)
    if member is None or (expected is not None and unquote(expected) != member.name):
        raise HTTPException(401, "Sign in to access the team board.")
    return member


def require_supervisor(member: Member | None) -> None:
    if member is not None and member.role != "supervisor":
        raise HTTPException(403, "Only supervisors can assign tasks.")


@router.get("")
def team_status(request: Request, response: Response):
    team: TeamAuth = request.app.state.team
    response.headers["Cache-Control"] = "no-store"
    status = {"enabled": team.enabled, "member": team.current_member(request)}
    if local_demo_available(request, team):
        status["demo"] = True
    if team.public_demo:
        status["publicDemoCodes"] = PUBLIC_DEMO_CODES
    return status


@router.post("/demo-login")
def demo_login(request: Request, response: Response, credentials: DemoLogin):
    team: TeamAuth = request.app.state.team
    if not local_demo_available(request, team):
        raise HTTPException(404, "Local demo sign-in is unavailable.")
    member = team.sign_in(team.demo_codes[credentials.role], request, response)
    response.headers["Cache-Control"] = "no-store"
    return {"enabled": True, "member": member, "demo": True}


@router.post("/login")
def login(request: Request, response: Response, credentials: Login):
    team: TeamAuth = request.app.state.team
    member = team.sign_in(credentials.code.get_secret_value(), request, response)
    response.headers["Cache-Control"] = "no-store"
    status = {"enabled": True, "member": member}
    if team.public_demo:
        status["publicDemoCodes"] = PUBLIC_DEMO_CODES
    return status


@router.post("/logout")
def logout(request: Request, response: Response):
    team: TeamAuth = request.app.state.team
    team.revoke(request)
    response.delete_cookie(COOKIE, path="/api", secure=team.secure, httponly=True, samesite="strict")
    response.headers["Cache-Control"] = "no-store"
    return {"enabled": team.enabled, "member": None}
