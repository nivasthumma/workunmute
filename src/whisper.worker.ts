import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;

let model: Promise<AutomaticSpeechRecognitionPipeline> | undefined;
const loadSpeechModel = pipeline as unknown as (
  task: "automatic-speech-recognition",
  modelId: string,
  options: { device: "wasm"; dtype: "q8"; revision: string },
) => Promise<AutomaticSpeechRecognitionPipeline>;

self.onmessage = async ({ data }: MessageEvent<{ samples: Float32Array; language: string }>) => {
  try {
    model ??= loadSpeechModel("automatic-speech-recognition", "Xenova/whisper-tiny", {
      device: "wasm",
      dtype: "q8",
      revision: "5332fcc35e32a33b86612b9a57a89be7906102b1",
    });
    const transcribe = await model;
    const result = await transcribe(data.samples, { language: data.language, task: "transcribe" });
    const text = (Array.isArray(result) ? result[0]?.text : result.text)?.trim() ?? "";
    self.postMessage({ text });
  } catch {
    self.postMessage({ error: true });
  }
};
