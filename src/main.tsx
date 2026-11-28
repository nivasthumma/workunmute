import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Task = { id: number; title: string; worker: string; completed: number };
type Draft =
  | { action: "assign"; title: string; worker: string }
  | { action: "complete"; task: Task };

interface Recognition {
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
}

const browser = window as Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const SpeechRecognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;

const prompts: Record<string, { example: string; assignment: (worker: string, title: string) => string; complete: (title: string) => string; saved: string }> = {
  "en-IN": {
    example: "Assign restock shelf to Meera",
    assignment: (worker, title) => `Assign “${title}” to ${worker}?`,
    complete: (title) => `Mark “${title}” complete?`,
    saved: "Task updated.",
  },
  "hi-IN": {
    example: "मीरा को शेल्फ भरने का काम दो",
    assignment: (worker, title) => `क्या ${worker} को “${title}” का काम दें?`,
    complete: (title) => `क्या “${title}” पूरा हुआ?`,
    saved: "काम अपडेट हो गया।",
  },
  "te-IN": {
    example: "మీరా కి షెల్ఫ్ నింపే పని ఇవ్వండి",
    assignment: (worker, title) => `${worker} కి “${title}” పని ఇవ్వాలా?`,
    complete: (title) => `“${title}” పని పూర్తయిందా?`,
    saved: "పని వివరాలు నవీకరించబడ్డాయి.",
  },
};

async function api<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(typeof result.detail === "string" ? result.detail : "Check the task details and try again.");
  }
  return result;
}

function App() {
  const [language, setLanguage] = useState("en-IN");
  const [transcript, setTranscript] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [pending, setPending] = useState<{ draft: Draft; requestId: string }>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const prompt = prompts[language];

  useEffect(() => {
    let active = true;
    api<Task[]>("tasks")
      .then((records) => { if (active) setTasks(records); })
      .catch(() => { if (active) setMessage("Could not load tasks. Refresh to reconnect."); });
    return () => { active = false; };
  }, []);

  function speak(text: string) {
    if (!("speechSynthesis" in window)) return;
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = language;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(speech);
  }

  function listen() {
    if (!SpeechRecognition) return;
    window.speechSynthesis?.cancel();
    const recognition = new SpeechRecognition();
    recognition.lang = language;
    recognition.onresult = ({ results }) => {
      setTranscript(results[0][0].transcript);
      setMessage("Check the transcript before reviewing.");
    };
    recognition.onerror = () => setMessage("Could not hear that clearly. Retry or type your request.");
    recognition.onend = () => setListening(false);
    try {
      recognition.start();
      setListening(true);
      setMessage("");
    } catch {
      setMessage("Microphone unavailable. You can type your request.");
    }
  }

  function review(draft: Draft) {
    const question = draft.action === "assign"
      ? prompt.assignment(draft.worker, draft.title)
      : prompt.complete(draft.task.title);
    setPending({ draft, requestId: crypto.randomUUID() });
    speak(question);
  }

  async function interpret() {
    setBusy(true);
    setMessage("");
    try {
      review(await api<Draft>("interpret", "POST", { text: transcript }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not review the request.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    const { draft, requestId } = pending;
    setBusy(true);
    setMessage("");
    try {
      const task = draft.action === "assign"
        ? await api<Task>("tasks", "POST", { title: draft.title, worker: draft.worker, request_id: requestId })
        : await api<Task>(`tasks/${draft.task.id}/complete`, "PUT");
      setTasks((records) => [task, ...records.filter((record) => record.id !== task.id)]
        .sort((first, second) => second.id - first.id));
      setPending(undefined);
      setTranscript("");
      setMessage(prompt.saved);
      speak(prompt.saved);
    } catch {
      setMessage("Could not confirm the update. Retry to check or save it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header>
        <span className="brand">WorkUnmute</span>
        <label>Voice language
          <select value={language} disabled={busy || listening || !!pending} onChange={(event) => setLanguage(event.target.value)}>
            <option value="en-IN">English (India)</option>
            <option value="hi-IN">हिन्दी</option>
            <option value="te-IN">తెలుగు</option>
          </select>
        </label>
      </header>
      <h1>Team tasks</h1>
      <div className="workspace">
        <section>
          <h2>Give an update</h2>
          <form onSubmit={(event) => { event.preventDefault(); void interpret(); }}>
            <label htmlFor="transcript">Say or type your request</label>
            <textarea id="transcript" maxLength={300} placeholder={prompt.example} value={transcript}
              disabled={busy || listening || !!pending} onChange={(event) => setTranscript(event.target.value)} />
            <div className="buttons">
              <button type="button" onClick={listen} disabled={!SpeechRecognition || busy || listening || !!pending}>
                {listening ? "Listening…" : "Use microphone"}
              </button>
              <button className="primary" disabled={!transcript.trim() || busy || listening || !!pending}>Review request</button>
            </div>
            {!SpeechRecognition && <small>Speech input is unavailable in this browser. Type to continue.</small>}
          </form>
          {pending && <div className="review">
            <h3>Confirm update</h3>
            <p>{pending.draft.action === "assign"
              ? prompt.assignment(pending.draft.worker, pending.draft.title)
              : prompt.complete(pending.draft.task.title)}</p>
            <div className="buttons">
              <button disabled={busy} onClick={() => { window.speechSynthesis?.cancel(); setPending(undefined); setMessage(""); }}>Cancel</button>
              <button className="primary" disabled={busy} onClick={confirm}>Confirm</button>
            </div>
          </div>}
          <p role="status">{message}</p>
        </section>
        <section>
          <h2>Task board</h2>
          {tasks.length === 0 && <p>Assigned tasks will appear here.</p>}
          <ul>{tasks.map((task) => <li key={task.id}>
            <div>
              <strong>{task.title}</strong>
              <small>#{task.id} · {task.worker}</small>
            </div>
            {task.completed ? <span className="done">Complete</span>
              : <button disabled={busy || listening || !!pending} onClick={() => { setMessage(""); review({ action: "complete", task }); }}>Mark complete</button>}
          </li>)}</ul>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
