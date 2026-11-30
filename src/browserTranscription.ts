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
let speechWorker: Worker | undefined;

export const browserWhisperSupported = typeof Worker !== "undefined" && typeof WebAssembly !== "undefined"
  && typeof AudioContext !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

function whisperWorker() {
  return speechWorker ??= new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
}

/** Start downloading and loading the model while the person is still speaking. */
export function warmUpWhisper() {
  try {
    whisperWorker().postMessage({ warm: true });
  } catch {
    // The transcription call reports the failure and triggers the fallback.
  }
}

export async function transcribeInBrowser(audio: Blob, language: string, names: string[], signal: AbortSignal): Promise<string> {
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
  const worker = whisperWorker();
  return new Promise((resolve, reject) => {
    const cleanUp = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      worker.onmessage = null;
      worker.onerror = null;
    };
    const stop = () => {
      cleanUp();
      worker.terminate();
      speechWorker = undefined;
    };
    const fail = () => {
      stop();
      reject(new Error("Whisper could not load or run in this browser."));
    };
    const abort = () => {
      stop();
      reject(signal.reason);
    };
    const timeout = window.setTimeout(fail, 180_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<{ text?: string; error?: boolean }>) => {
      if (data.error) { fail(); return; }
      cleanUp();
      resolve(data.text ?? "");
    };
    worker.onerror = fail;
    const { name, code } = languages[language] ?? languages["en-IN"];
    worker.postMessage({ samples, language: name, code, prompt: voicePrompt(code, names) }, [samples.buffer]);
  });
}
