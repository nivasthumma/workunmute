import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

import app


class TaskApiTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        database_path = patch.object(app, "DB", Path(folder.name) / "tasks.sqlite3")
        database_path.start()
        self.addCleanup(database_path.stop)

    def test_interpretation_preserves_names_and_does_not_write(self):
        phrases = (
            ("Please assign Restock Shelf to Meera please!", "Restock Shelf", "Meera"),
            ("मीरा को शेल्फ २ भरने का काम दो", "शेल्फ २ भरने", "मीरा"),
            ("మీరా కి షెల్ఫ్ ౨ నింపే పని ఇవ్వండి", "షెల్ఫ్ ౨ నింపే", "మీరా"),
        )
        with TestClient(app.app) as client:
            for phrase, title, worker in phrases:
                with self.subTest(phrase=phrase):
                    result = client.post("/api/interpret", json={"text": phrase})
                    self.assertEqual(result.status_code, 200, result.text)
                    self.assertEqual(result.json(), {"action": "assign", "title": title, "worker": worker})
            self.assertEqual(client.post("/api/interpret", json={"text": "unclear noise"}).status_code, 422)
            self.assertEqual(client.get("/api/tasks").json(), [])

    def test_interpretation_tolerates_speech_engine_output(self):
        with TestClient(app.app) as client:
            for title, worker in (("count stock", "Meera"), ("clean cooler", "रवि")):
                created = client.post("/api/tasks", json={"request_id": str(uuid4()), "title": title, "worker": worker})
                self.assertEqual(created.status_code, 201, created.text)
            cases = (
                ("Assign restock shelf to Mira.", {"action": "assign", "title": "restock shelf", "worker": "Meera"}),
                ("Assign, face labels to Mohan.", {"action": "assign", "title": "face labels", "worker": "Mohan"}),
                ("रवी को कूलर साफ करने का काम दो।", {"action": "assign", "title": "कूलर साफ करने", "worker": "रवि"}),
            )
            for phrase, expected in cases:
                with self.subTest(phrase=phrase):
                    self.assertEqual(client.post("/api/interpret", json={"text": phrase}).json(), expected)
            for phrase in ("Mark task two as complete.", "काम दो हो गया।", "పని రెండు పూర్తయింది",
                           "Task 2 is done.", "Task #2 done", "Task number 2 done"):
                with self.subTest(phrase=phrase):
                    result = client.post("/api/interpret", json={"text": phrase})
                    self.assertEqual(result.status_code, 200, result.text)
                    self.assertEqual(result.json()["task"]["id"], 2)

    def test_voice_prompt_uses_team_names_and_script(self):
        self.assertEqual(app.voice_prompt("en", []), "Task 4 done.")
        self.assertEqual(app.voice_prompt("en", ["Meera", "Ravi"]),
                         "Team: Meera, Ravi. Assign stock count to Meera. Task 4 done.")
        self.assertTrue(app.voice_prompt("hi", ["मीरा"]).startswith("टीम: मीरा।"))

    def test_retry_completion_and_restart(self):
        draft = {"request_id": str(uuid4()), "title": "Restock cabinet", "worker": "Meera"}
        with TestClient(app.app) as client:
            first = client.post("/api/tasks", json=draft)
            self.assertEqual(first.status_code, 201, first.text)
            task = first.json()
            self.assertEqual(client.post("/api/tasks", json=draft).json(), task)
            self.assertEqual(client.post("/api/tasks", json={**draft, "title": "Different task"}).status_code, 409)
            self.assertEqual(client.get("/api/tasks").json(), [task])

            result = client.post("/api/interpret", json={"text": "పని ౧ పూర్తయింది"})
            self.assertEqual(result.json(), {"action": "complete", "task": task})
            self.assertEqual(client.get("/api/tasks").json(), [task])

            completed = {**task, "completed": 1}
            for _ in range(2):
                self.assertEqual(client.put("/api/tasks/1/complete").json(), completed)
            self.assertEqual(client.put("/api/tasks/9/complete").status_code, 404)
            self.assertEqual(
                client.post("/api/interpret", json={"text": "task 9999999999999999999 done"}).status_code,
                404,
            )

        with TestClient(app.app) as client:
            self.assertEqual(client.get("/api/tasks").json(), [completed])


if __name__ == "__main__":
    unittest.main()
