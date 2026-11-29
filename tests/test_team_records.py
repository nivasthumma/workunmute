import json
import os
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

import app


class TeamRecordTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.db = Path(self.stack.enter_context(tempfile.TemporaryDirectory())) / "workunmute.sqlite3"
        self.stack.enter_context(patch.object(app, "DB", self.db))
        self.codes = {name: secrets.token_urlsafe(32) for name in ("Ira", "Aman", "Lead")}
        team = {
            code: {"name": name, "role": "supervisor" if name == "Lead" else "worker"}
            for name, code in self.codes.items()
        }
        self.stack.enter_context(patch.dict(os.environ, {
            "WORKUNMUTE_TEAM_CODES": json.dumps(team),
            "WORKUNMUTE_TEAM_SECURE_COOKIE": "false",
        }))

    def login(self, client, name):
        response = client.post("/api/team/login", json={"code": self.codes[name]})
        self.assertEqual(response.status_code, 200, response.text)

    def test_handover_is_visible_only_to_participants_and_acknowledged_once(self):
        with TestClient(app.app) as client:
            self.assertEqual(client.get("/api/handovers").status_code, 401)
            self.login(client, "Ira")
            self.assertEqual(client.get("/api/handovers/recipients").json(), [
                {"name": "Aman", "role": "worker"}, {"name": "Lead", "role": "supervisor"},
            ])
            draft = {"recipient": "aman", "message": "Check the delivery count", "request_id": str(uuid4())}
            row = client.post("/api/handovers", json=draft)
            self.assertEqual(row.status_code, 201, row.text)
            record = row.json()
            self.assertEqual(record["recipient"], "Aman")
            self.assertIsNone(record["acknowledged_at"])
            ack_path = f"/api/handovers/{record['id']}/acknowledge"
            self.assertEqual(client.post("/api/handovers", json=draft).json(), record)
            self.assertEqual(client.post("/api/handovers", json={**draft, "message": "Different message"}).status_code, 409)
            self.assertEqual(client.post("/api/handovers", json={**draft, "recipient": "Ira"}).status_code, 422)
            self.assertEqual(client.put(ack_path).status_code, 404)
            self.login(client, "Lead")
            self.assertEqual(client.get("/api/handovers").json(), [])
            self.assertEqual(client.put(ack_path).status_code, 404)
            self.login(client, "Aman")
            self.assertEqual(client.get("/api/handovers").json(), [record])
            acknowledged = client.put(ack_path)
            self.assertEqual(acknowledged.status_code, 200)
            self.assertIsNotNone(acknowledged.json()["acknowledged_at"])
            self.assertEqual(client.put(ack_path).json(), acknowledged.json())
            self.login(client, "Ira")
            self.assertEqual(client.get("/api/handovers").json(), [acknowledged.json()])

    def test_wages_require_exact_integer_amount_and_stay_private_after_restart(self):
        with TestClient(app.app) as client:
            self.assertEqual(client.get("/api/wages").status_code, 401)
            self.login(client, "Ira")
            draft = {"work_date": "2026-11-29", "amount_paise": 38550, "note": "Sample shift", "request_id": str(uuid4())}
            for invalid in (0, -1, 385.5, "38550", True, 1_000_000_001):
                self.assertEqual(client.post("/api/wages", json={**draft, "amount_paise": invalid}).status_code, 422)
            self.assertEqual(client.post("/api/wages", json={**draft, "work_date": "2026-02-30"}).status_code, 422)
            created = client.post("/api/wages", json=draft)
            self.assertEqual(created.status_code, 201, created.text)
            self.assertEqual(created.json()["amount_paise"], 38550)
            self.assertEqual(created.json()["corrections"], [])
            wages_id = created.json()["id"]
            path = f"/api/wages/{wages_id}/corrections"
            correction = {"amount_paise": 38725, "reason": "Corrected the amount", "request_id": str(uuid4())}
            self.login(client, "Aman")
            self.assertEqual(client.get("/api/wages").json(), [])
            self.assertEqual(client.post(path, json=correction).status_code, 404)
            self.assertEqual(client.post("/api/wages", json=draft).status_code, 201)
            self.login(client, "Lead")
            self.assertEqual(client.get("/api/wages").status_code, 403)
            self.assertEqual(client.post("/api/wages", json=draft).status_code, 403)
            self.assertEqual(client.post(path, json=correction).status_code, 403)
            self.login(client, "Ira")

            with ThreadPoolExecutor(max_workers=4) as pool:
                responses = list(pool.map(lambda _: client.post(path, json=correction), range(4)))
            self.assertEqual([response.status_code for response in responses], [200] * 4)
            updated = responses[0].json()
            self.assertTrue(all(response.json() == updated for response in responses))
            self.assertEqual(updated["amount_paise"], 38725)
            self.assertEqual(len(updated["corrections"]), 1)
            self.assertEqual(updated["corrections"][0]["previous_amount_paise"], 38550)
            self.assertEqual(updated["corrections"][0]["amount_paise"], 38725)
            self.assertEqual(client.post("/api/wages", json=draft).json(), updated)
            self.assertEqual(client.post(path, json={**correction, "reason": "Conflicting reason"}).status_code, 409)
            self.assertEqual(client.post(path, json={**correction, "request_id": str(uuid4())}).status_code, 422)

        with TestClient(app.app) as client:
            self.login(client, "Ira")
            self.assertEqual(client.get("/api/wages").json(), [updated])
