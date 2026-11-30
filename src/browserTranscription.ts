const languages: Record<string, string> = { "en-IN": "english", "hi-IN": "hindi", "te-IN": "telugu" };
let speechWorker: Worker | undefined;

export async function transcribeInBrowser(audio: Blob, language: string, signal: AbortSignal): Promise<string> {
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
  const worker = speechWorker ??= new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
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
      reject(new Error("Could not load or run the browser speech model. Check the model download connection or type your request."));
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
    worker.postMessage({ samples, language: languages[language] ?? "english" }, [samples.buffer]);
  });
}
