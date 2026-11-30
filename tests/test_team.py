import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

import app


class TeamApiTests(unittest.TestCase):
    SUPERVISOR = "sample-supervisor-code-11111"
    WORKER = "sample-worker-code-222222222"
    TEAM = {
        SUPERVISOR: {"name": "Nila", "role": "supervisor"},
        WORKER: {"name": "Straße", "role": "worker"},
    }

    def setUp(self):
        database_dir = tempfile.TemporaryDirectory()
        self.addCleanup(database_dir.cleanup)
        database_path = patch.object(app, "DB", Path(database_dir.name) / "team.sqlite3")
        database_path.start()
        self.addCleanup(database_path.stop)

    def client(self, enabled=True, secure=False):
        env = {
            "WORKUNMUTE_TEAM_CODES": json.dumps(self.TEAM) if enabled else "",
            "WORKUNMUTE_TEAM_SECURE_COOKIE": str(secure).lower(),
        }
        environment = patch.dict("os.environ", env)
        environment.start()
        self.addCleanup(environment.stop)
        return TestClient(app.app, base_url="https://testserver" if secure else "http://testserver")

    def test_names_spoken_in_other_scripts_reach_the_team_member(self):
        team = {
            self.SUPERVISOR: {"name": "Kiran", "role": "supervisor"},
            self.WORKER: {"name": "Meera", "role": "worker"},
        }
        with patch.object(self, "TEAM", team), self.client() as client:
            self.assertEqual(client.post("/api/team/login", json={"code": self.SUPERVISOR}).status_code, 200)
            for phrase in ("मीरा को शेल्फ भरने का काम दो", "మీరా కి షెల్ఫ్ నింపే పని ఇవ్వండి",
                           "Assign restock shelf to Mira.", "Assign restock shelf to Mohan"):
                with self.subTest(phrase=phrase):
                    result = client.post("/api/interpret", json={"text": phrase}).json()
                    self.assertEqual(result["worker"], "Mohan" if "Mohan" in phrase else "Meera")

    def test_disabled_team_preserves_public_task_workflow(self):
        with self.client(enabled=False) as client:
            state = client.get("/api/team")
            self.assertEqual(state.json(), {"enabled": False, "member": None})
            self.assertEqual(client.get("/api/tasks").json(), [])
            response = client.post("/api/tasks", json=self.assignment("Restock shelves", "Meera"))
            self.assertEqual(response.status_code, 201)

    def test_demo_sign_in_requires_opt_in_and_loopback(self):
        options = {"base_url": "http://localhost", "client": ("127.0.0.1", 50000)}
        with patch.dict("os.environ", {"WORKUNMUTE_LOCAL_DEMO": "0"}):
            with TestClient(app.app, **options) as client:
                self.assertEqual(client.post("/api/team/demo-login", json={"role": "worker"}).status_code, 404)

        with patch.dict("os.environ", {
            "WORKUNMUTE_LOCAL_DEMO": "1",
            "WORKUNMUTE_TEAM_CODES": "",
            "WORKUNMUTE_TEAM_SECURE_COOKIE": "false",
        }):
            with TestClient(app.app, **options) as client:
                self.assertTrue(client.get("/api/team").json()["demo"])
                response = client.post("/api/team/demo-login", json={"role": "worker"})
                self.assertEqual(response.json()["member"], {"name": "Meera", "role": "worker"})
                self.assertEqual(client.get("/api/wages").status_code, 200)
                self.assertEqual(client.post(
                    "/api/team/demo-login", json={"role": "supervisor"}, headers={"Host": "example.org"},
                ).status_code, 404)

    def test_enabled_team_requires_a_valid_code(self):
        with self.client() as client:
            self.assertEqual(client.get("/api/team").json(), {"enabled": True, "member": None})
            self.assertEqual(client.get("/api/tasks").status_code, 401)
            self.assertEqual(client.post("/api/interpret", json={"text": "Task 1 done"}).status_code, 401)
            self.assertEqual(client.post("/api/tasks", json=self.assignment("Restock", "Meera")).status_code, 401)
            self.assertEqual(client.put("/api/tasks/1/complete").status_code, 401)
            self.assertEqual(
                client.post("/api/voice/transcribe?language=en-IN").status_code,
                401,
            )
            self.assertEqual(client.post("/api/team/login", json={"code": "invalid-code"}).status_code, 401)
            self.assertEqual(client.get("/api/team").json(), {"enabled": True, "member": None})

            self.login(client, self.SUPERVISOR)
            session = client.get("/api/team")
            self.assertEqual(session.json(), {"enabled": True, "member": self.TEAM[self.SUPERVISOR]})
            self.assertEqual(client.get("/api/tasks").json(), [])
            signed_in_cookies = dict(client.cookies)
            self.assertTrue(signed_in_cookies)
            self.assertIn(client.post("/api/team/logout").status_code, (200, 204))
            self.assertEqual(client.get("/api/team").json(), {"enabled": True, "member": None})
            self.assertEqual(client.get("/api/tasks").status_code, 401)
            client.cookies.update(signed_in_cookies)
            self.assertEqual(client.get("/api/tasks").status_code, 401)

    def test_stale_tab_cannot_use_a_different_members_session(self):
        with self.client() as client:
            self.login(client, self.SUPERVISOR)
            stale_header = {"X-WorkUnmute-Member": "Stra%C3%9Fe"}
            result = client.post(
                "/api/tasks",
                json=self.assignment("Stale update", "Meera"),
                headers=stale_header,
            )
            self.assertEqual(result.status_code, 401)
            self.assertEqual(client.get("/api/tasks").json(), [])
            self.login(client, self.WORKER)
            self.assertEqual(client.get("/api/tasks", headers=stale_header).status_code, 200)

    def test_signed_in_cookie_security_flags(self):
        with self.client(secure=True) as client:
            response = self.login(client, self.SUPERVISOR)
            flags = {flag.strip().lower() for flag in response.headers["set-cookie"].split(";")[1:]}
            self.assertTrue({"httponly", "secure", "samesite=strict", "path=/api"} <= flags)
            self.assertEqual(client.get("/api/tasks").status_code, 200)

    def test_malformed_team_configuration_fails_closed(self):
        with patch.dict("os.environ", {"WORKUNMUTE_TEAM_CODES": "{bad json"}):
            with self.assertRaisesRegex(RuntimeError, "Invalid WORKUNMUTE_TEAM_CODES"):
                with TestClient(app.app):
                    self.fail("The app started with malformed team configuration.")

    def test_worker_can_see_and_complete_only_their_own_legacy_tasks(self):
        with self.client() as client:
            self.login(client, self.SUPERVISOR)
            elsewhere = client.post("/api/tasks", json=self.assignment("Clean counter", "Meera"))
            self.assertEqual(elsewhere.status_code, 201, elsewhere.text)
            other_task = elsewhere.json()
            with app.database() as db:
                cursor = db.execute(
                    "INSERT INTO tasks (request_id, title, worker) VALUES (?, ?, ?)",
                    (str(uuid4()), "Check stock", " STRASSE "),
                )
                own_id = cursor.lastrowid

            self.login(client, self.WORKER)
            session = client.get("/api/team")
            self.assertEqual(session.json(), {"enabled": True, "member": self.TEAM[self.WORKER]})
            self.assertEqual([task["id"] for task in client.get("/api/tasks").json()], [own_id])
            self.assertEqual(
                client.post("/api/interpret", json={"text": "Assign sweep to Meera"}).status_code,
                403,
            )
            self.assertEqual(
                client.post("/api/tasks", json=self.assignment("Sweep", "Meera")).status_code,
                403,
            )

            other_id = other_task["id"]
            unknown_id = own_id + 100
            denied_preview = client.post("/api/interpret", json={"text": f"Task {other_id} done"})
            missing_preview = client.post("/api/interpret", json={"text": f"Task {unknown_id} done"})
            self.assertEqual(denied_preview.status_code, 404)
            self.assertEqual(denied_preview.json(), missing_preview.json())
            self.assertEqual(client.put(f"/api/tasks/{other_id}/complete").status_code, 404)

            preview = client.post("/api/interpret", json={"text": f"Task {own_id} done"})
            self.assertEqual(preview.status_code, 200, preview.text)
            self.assertEqual(preview.json()["task"]["completed"], 0)
            own = client.put(f"/api/tasks/{own_id}/complete")
            self.assertEqual(own.status_code, 200, own.text)
            self.assertEqual(own.json()["completed"], 1)

            self.login(client, self.SUPERVISOR)
            tasks = {task["id"]: task for task in client.get("/api/tasks").json()}
            self.assertEqual(set(tasks), {own_id, other_id})
            self.assertEqual(tasks[other_id]["completed"], 0)

    @staticmethod
    def assignment(title, worker):
        return {"request_id": str(uuid4()), "title": title, "worker": worker}

    def login(self, client, code):
        response = client.post("/api/team/login", json={"code": code})
        self.assertEqual(response.status_code, 200, response.text)
        return response
