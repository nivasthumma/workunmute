import type { WorkerReply } from "./whisper.worker";

const languages: Record<string, { name: string; code: string }> = {
  "en-IN": { name: "english", code: "en" },
  "hi-IN": { name: "hindi", code: "hi" },
  "te-IN": { name: "telugu", code: "te" },
};
// Keep in step with VOICE_PROMPTS in app.py.
const prompts: Record<string, [string, string, string]> = {
  en: ["Team: {names}.", "Assign stock count to {name}. Task 4 done.", "Task 4 done."],
  hi: ["टीम: {names}।", "{name} को गिनती का काम दो। काम 4 हो गया।", "काम 4 हो गया।"],
  te: ["టీమ్: {names}.", "{name} కి లెక్కింపు పని ఇవ్వండి. పని 4 పూర్తయింది.", "పని 4 పూర్తయింది."],
};

export function voicePrompt(code: string, names: string[]) {
  const [team, example, fallback] = prompts[code] ?? prompts.en;
  if (!names.length) return fallback;
  return `${team.replace("{names}", names.slice(0, 20).join(", "))} ${example.replace("{name}", names[0])}`;
}

export const browserWhisperSupported = typeof Worker !== "undefined" && typeof WebAssembly !== "undefined"
  && typeof AudioContext !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

// Model status shared with the UI, so people see the one-time download instead of a silent wait.
export type WhisperStatus = { state: "idle" | "loading" | "ready" | "error"; percent: number };
let status: WhisperStatus = { state: "idle", percent: 0 };
const listeners = new Set<() => void>();
function setStatus(next: WhisperStatus) {
  status = next;
  document.documentElement.dataset.voiceModel = next.state;
  listeners.forEach((listener) => listener());
}
export const whisperStatus = {
  get: () => status,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

let speechWorker: Worker | undefined;
function whisperWorker() {
  if (speechWorker) return speechWorker;
  const worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", ({ data }: MessageEvent<WorkerReply>) => {
    if (data.type === "progress") {
      setStatus({ state: "loading", percent: data.total ? Math.min(99, Math.round((data.loaded / data.total) * 100)) : 0 });
    } else if (data.type === "ready") {
      setStatus({ state: "ready", percent: 100 });
    } else if (data.type === "load-error") {
      setStatus({ state: "error", percent: 0 });
    }
  });
  // If the worker script itself cannot load (offline, blocked), report it instead of showing 0% forever.
  worker.addEventListener("error", () => {
    if (speechWorker === worker) speechWorker = undefined;
    setStatus({ state: "error", percent: 0 });
  });
  speechWorker = worker;
  return worker;
}

/** Whether downloading the model in the background is reasonable on this connection. */
export function canPreloadWhisper() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !connection?.saveData && !["slow-2g", "2g"].includes(connection?.effectiveType ?? "");
}

/** Start downloading and loading the model before the first recording. */
export function preloadWhisper() {
  try {
    if (status.state === "idle" || status.state === "error") setStatus({ state: "loading", percent: status.percent });
    whisperWorker().postMessage({ type: "load" });
  } catch {
    setStatus({ state: "error", percent: 0 });
  }
}

export async function transcribeInBrowser(audio: Blob, language: string, names: string[], signal: AbortSignal,
  promptOverride?: string): Promise<string> {
  const context = new AudioContext({ sampleRate: 16000 });
  let samples: Float32Array;
  try {
    const decoded = await context.decodeAudioData(await audio.arrayBuffer());
    samples = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const input = decoded.getChannelData(channel);
      for (let i = 0; i < input.length; i++) samples[i] += input[i] / decoded.numberOfChannels;
    }
  } finally {
    await context.close();
  }
  signal.throwIfAborted();
  // Skip silent or near-silent recordings; Whisper tends to invent text for them.
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (samples.length < 16000 * 0.3 || peak < 0.02) return "";
  const worker = whisperWorker();
  if (status.state !== "ready") setStatus({ state: "loading", percent: status.percent });
  return new Promise((resolve, reject) => {
    const cleanUp = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      worker.removeEventListener("message", onReply);
      worker.removeEventListener("error", fail);
    };
    const stop = () => {
      cleanUp();
      worker.terminate();
      speechWorker = undefined;
      setStatus({ state: "idle", percent: 0 });
    };
    const fail = () => {
      stop();
      setStatus({ state: "error", percent: 0 });
      reject(new Error("Whisper could not load or run in this browser."));
    };
    const abort = () => {
      stop();
      reject(signal.reason);
    };
    const onReply = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.type === "error") fail();
      else if (data.type === "result") {
        cleanUp();
        resolve(data.text);
      }
    };
    const timeout = window.setTimeout(fail, 180_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.addEventListener("message", onReply);
    worker.addEventListener("error", fail);
    const { name, code } = languages[language] ?? languages["en-IN"];
    worker.postMessage({ type: "transcribe", samples, language: name, code, prompt: promptOverride ?? voicePrompt(code, names) },
      [samples.buffer]);
  });
}
