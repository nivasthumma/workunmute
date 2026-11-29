import os
import socket
import tempfile
from datetime import date
from pathlib import Path
from threading import Thread
from time import monotonic, sleep

import httpx
import uvicorn
from playwright.sync_api import expect, sync_playwright

MOCK_SPEECH = """
window.testSpeech = { input: null, output: null };
Object.defineProperty(window, "speechSynthesis", { value: {
    speak(utterance) { window.testSpeech.output = utterance.text; },
    cancel() {}
}});
window.SpeechRecognition = class {
    start() {
        setTimeout(() => {
            if (this.aborted) return;
            const next = window.testSpeech.input;
            if (next?.error) this.onerror(next);
            else this.onresult({ results: [[{ transcript: next ?? "" }]] });
            this.onend();
        }, 20);
    }
    abort() {
        this.aborted = true;
        this.onend();
    }
};
"""


def run_browser(url):
    with sync_playwright() as playwright, httpx.Client(base_url=url, trust_env=False) as api:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_EXECUTABLE"))
        page = browser.new_page(viewport={"width": 390, "height": 844})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script(MOCK_SPEECH)
        page.goto(url)

        transcript = page.get_by_label("Say or type your request")
        status = page.get_by_role("status")
        review = page.get_by_role("button", name="Review request")
        confirmation = page.get_by_role("heading", name="Confirm update")

        def speak(value, button_name):
            page.evaluate("(value) => window.testSpeech.input = value", value)
            page.get_by_role("button", name=button_name).click()

        page.get_by_role("button", name="Try an example").click()
        expect(transcript).to_have_value("Assign restock shelf to Meera")

        speak({"error": "not-allowed"}, "Use microphone")
        expect(status).to_contain_text("Microphone access is unavailable")
        transcript.fill("Unclear noise")
        review.click()
        expect(status).to_contain_text("Try")

        speak("Assign restock shelf to Meera", "Use microphone")
        expect(transcript).to_have_value("Assign restock shelf to Meera")
        review.click()
        expect(confirmation).to_be_visible()
        assert page.evaluate("window.testSpeech.output").startswith("Assign")
        assert api.get("/api/tasks").json() == []

        speak("maybe", "Answer by voice")
        expect(status).to_contain_text("or use the buttons")
        assert api.get("/api/tasks").json() == []
        speak("cancel", "Answer by voice")
        expect(confirmation).to_have_count(0)
        assert api.get("/api/tasks").json() == []

        peer = browser.new_page()
        peer.goto(url)
        expect(peer.get_by_text("Assigned tasks will appear here.")).to_be_visible()

        transcript.fill("Assign restock cabinet to Meera")
        review.click()
        speak("confirm", "Answer by voice")
        expect(page.get_by_text("restock cabinet", exact=True)).to_be_visible()
        expect(peer.get_by_text("restock cabinet", exact=True)).to_be_visible(timeout=8_000)

        peer.get_by_role("button", name="Mark complete").click()
        peer.get_by_role("button", name="Confirm", exact=True).click()
        completed = page.get_by_text("Complete", exact=True)
        expect(completed).to_be_visible(timeout=8_000)
        peer.close()
        filters = page.get_by_role("group", name="Task status")
        filters.get_by_role("button", name="Open").click()
        expect(page.get_by_text("No matching tasks")).to_be_visible()
        filters.get_by_role("button", name="Completed").click()
        expect(completed).to_be_visible()
        search = page.get_by_role("searchbox", name="Search tasks")
        search.fill("nobody")
        expect(completed).to_have_count(0)
        page.get_by_role("button", name="Clear filters").click()
        expect(completed).to_be_visible()
        search.fill("Meera")
        expect(completed).to_be_visible()
        page.reload()
        expect(completed).to_be_visible()

        transcript.fill("Assign check inventory to Ravi")
        review.click()
        page.get_by_label("Due date (optional)").fill(date.today().isoformat())
        page.get_by_role("button", name="Confirm", exact=True).click()
        due_task = page.get_by_role("listitem").filter(has_text="check inventory")
        expect(due_task).to_contain_text("Due today")
        filters.get_by_role("button", name="Due today").click()
        expect(due_task).to_be_visible()
        expect(completed).to_have_count(0)
        assignee = page.get_by_label("Assignee")
        assignee.select_option("Meera")
        expect(page.get_by_text("No matching tasks")).to_be_visible()
        page.get_by_role("button", name="Clear filters").click()
        expect(assignee).to_have_value("")
        expect(completed).to_be_visible()
        expect(due_task).to_be_visible()

        assert page.locator("body").evaluate("(body) => body.scrollWidth === window.innerWidth")
        page.set_viewport_size({"width": 1440, "height": 900})
        voice, board = [page.locator(id_).bounding_box() for id_ in ("#voice", "#board")]
        assert voice["x"] + voice["width"] < board["x"], "Desktop panels should be side by side"
        assert not errors, errors


def main():
    if not Path("dist/index.html").is_file():
        raise SystemExit("Build the frontend with npm run build before running this test.")

    with tempfile.TemporaryDirectory() as folder, socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        os.environ["WORKUNMUTE_DB"] = str(Path(folder) / "tasks.sqlite3")
        server = uvicorn.Server(uvicorn.Config("app:app", log_level="warning"))
        runner = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        runner.start()
        try:
            deadline = monotonic() + 10
            while not server.started and runner.is_alive() and monotonic() < deadline:
                sleep(0.05)
            if not server.started:
                raise RuntimeError("The local test server did not start.")
            run_browser(f"http://127.0.0.1:{port}")
        finally:
            server.should_exit = True
            runner.join(timeout=10)
    print("Browser smoke passed with simulated speech and real SQLite storage.")


if __name__ == "__main__":
    main()
