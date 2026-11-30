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
    static available({ langs }) {
        if (langs[0] === "en-IN") return Promise.resolve("unavailable");
        return Promise.resolve("downloadable");
    }
    static install() { return Promise.resolve(true); }
    start() {
        window.testSpeech.local = this.processLocally === true;
        window.testSpeech.language = this.lang;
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

MOCK_RECORDER = """
window.Worker = class { constructor() { throw new Error("Whisper model download blocked in tests"); } };
navigator.mediaDevices.getUserMedia = () => Promise.resolve({ getTracks: () => [] });
window.MediaRecorder = class {
    constructor() { this.state = "inactive"; this.mimeType = "audio/webm"; }
    start() { this.state = "recording"; }
    stop() {
        this.state = "inactive";
        this.ondataavailable({ data: new Blob(["not audio"], { type: "audio/webm" }) });
        this.onstop();
    }
};
"""


def run_browser(url):
    with sync_playwright() as playwright, httpx.Client(base_url=url, trust_env=False) as api:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_EXECUTABLE"))
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script(MOCK_SPEECH)
        page.add_init_script(MOCK_RECORDER)
        page.goto(url)

        transcript = page.get_by_label("Say or type your request")
        status = page.get_by_role("status")
        review = page.get_by_role("button", name="Review request")
        confirmation = page.get_by_role("heading", name="Confirm update")

        def speak(value, button_name):
            page.evaluate("(value) => window.testSpeech.input = value", value)
            page.get_by_role("button", name=button_name).click()

        # Whisper is the default engine; when it cannot run, the desk falls back to browser speech.
        expect(page.get_by_text("Voice: Whisper in this browser")).to_be_visible()
        language = page.locator(".topbar select")
        language.select_option("hi-IN")
        expect(page.get_by_text("more accurate for Hindi and Telugu")).to_be_visible()
        language.select_option("en-IN")
        expect(page.get_by_text("Voice: Whisper in this browser")).to_be_visible()
        page.get_by_role("button", name="Use microphone").click()
        page.get_by_role("button", name="Stop microphone").click()
        expect(status).to_contain_text("Switched to browser speech recognition")
        expect(page.get_by_text("Voice: browser speech recognition")).to_be_visible()
        page.get_by_role("button", name="Use Whisper").click()
        expect(page.get_by_text("Voice: Whisper in this browser")).to_be_visible()
        page.get_by_role("button", name="Use browser speech instead").click()
        expect(page.get_by_text("Voice: browser speech recognition")).to_be_visible()

        page.get_by_role("button", name="Try an example").click()
        expect(transcript).to_have_value("Assign restock shelf to Meera")

        speak({"error": "not-allowed"}, "Use microphone")
        expect(status).to_contain_text("Microphone access is unavailable")
        speak({"error": "network"}, "Use microphone")
        expect(status).to_contain_text("online speech service is unavailable")
        page.get_by_role("button", name="Try on-device speech").click()
        expect(status).to_contain_text("English (US) pack")
        transcript.fill("Unclear noise")
        review.click()
        expect(status).to_contain_text("Try")

        speak("Assign restock shelf to Meera", "Use microphone")
        expect(transcript).to_have_value("Assign restock shelf to Meera")
        assert page.evaluate("window.testSpeech.local && window.testSpeech.language === 'en-US'")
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

        peer = browser.new_page(viewport={"width": 360, "height": 568})
        peer.goto(url)
        navigation = peer.get_by_role("navigation", name="Workspace")
        expect(peer.get_by_role("button", name="Review request")).to_be_in_viewport(ratio=1)
        navigation.get_by_role("button", name="Task board").click()
        expect(peer.get_by_text("Assigned tasks will appear here.")).to_be_visible()

        transcript.fill("Assign restock cabinet to Meera")
        review.click()
        speak("confirm", "Answer by voice")
        expect(page.get_by_text("restock cabinet", exact=True)).to_be_visible()
        expect(peer.get_by_text("restock cabinet", exact=True)).to_be_visible(timeout=8_000)

        peer.get_by_role("button", name="Mark complete").click()
        expect(navigation.get_by_role("button", name="Voice desk")).to_have_attribute("aria-pressed", "true")
        expect(peer.get_by_role("button", name="Confirm", exact=True)).to_be_in_viewport(ratio=1)
        assert peer.locator("#voice").evaluate("(panel) => panel.scrollHeight === panel.clientHeight")
        peer.get_by_role("button", name="Confirm", exact=True).click()
        assert peer.evaluate("document.documentElement.scrollHeight === window.innerHeight")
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
        voice, board = [page.locator(id_).bounding_box() for id_ in ("#voice", "#board")]
        assert voice["x"] + voice["width"] < board["x"], "Desktop panels should be side by side"
        assert voice["y"] + voice["height"] == board["y"] + board["height"]
        assert 0 <= 900 - voice["y"] - voice["height"] <= 16
        assert page.evaluate("document.documentElement.scrollHeight === window.innerHeight")
        page.set_viewport_size({"width": 390, "height": 620})
        header = page.locator(".topbar")
        panel = page.locator("#voice")
        voice = panel.bounding_box()
        assert 0 <= 620 - voice["y"] - voice["height"] <= 12
        top = header.bounding_box()["y"]
        assert panel.evaluate("(panel) => panel.scrollHeight === panel.clientHeight")
        expect(review).to_be_in_viewport(ratio=1)
        assert header.bounding_box()["y"] == top
        assert page.evaluate("document.documentElement.scrollHeight === window.innerHeight && window.scrollY === 0")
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
