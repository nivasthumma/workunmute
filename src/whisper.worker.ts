import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;

// whisper-base understands Indian English commands far better than whisper-tiny (about 77 MB, downloaded once).
const MODEL = "Xenova/whisper-base";
const REVISION = "64da57285918e20ea79ea5c88eed7197933abaa8";

type Ids = { tolist(): (number | bigint)[][] };
type Speech = AutomaticSpeechRecognitionPipeline & {
  processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  tokenizer: {
    encode(text: string, options: { add_special_tokens: boolean }): number[];
    decode(ids: number[], options: { skip_special_tokens: boolean }): string;
  };
  model: {
    generation_config: {
      decoder_start_token_id: number;
      prev_sot_token_id?: number;
      no_timestamps_token_id: number;
      lang_to_id: Record<string, number>;
      task_to_id: Record<string, number>;
    };
    generate(options: { inputs: unknown; decoder_input_ids: number[]; max_new_tokens: number }): Promise<Ids>;
  };
};

let model: Promise<Speech> | undefined;
const loadSpeechModel = pipeline as unknown as (
  task: "automatic-speech-recognition",
  modelId: string,
  options: { device: "wasm"; dtype: "q8"; revision: string },
) => Promise<Speech>;

// Whisper reads earlier text placed before <|startoftranscript|> as context. Feeding it the team's names and the
// command style, in the language's own script, fixes misheard names and keeps Hindi in Devanagari.
async function transcribeWithPrompt(speech: Speech, samples: Float32Array, code: string, prompt: string) {
  const { input_features } = await speech.processor(samples);
  const config = speech.model.generation_config;
  const context = speech.tokenizer.encode(` ${prompt}`, { add_special_tokens: false }).slice(-200);
  const start = [
    config.prev_sot_token_id ?? 50361, ...context,
    config.decoder_start_token_id, config.lang_to_id[`<|${code}|>`], config.task_to_id.transcribe, config.no_timestamps_token_id,
  ];
  const output = await speech.model.generate({ inputs: input_features, decoder_input_ids: start, max_new_tokens: 96 });
  const ids = output.tolist()[0].map(Number).slice(start.length);
  return speech.tokenizer.decode(ids, { skip_special_tokens: true }).trim();
}

self.onmessage = async ({ data }: MessageEvent<{ samples?: Float32Array; language?: string; code?: string; prompt?: string; warm?: boolean }>) => {
  try {
    model ??= loadSpeechModel("automatic-speech-recognition", MODEL, { device: "wasm", dtype: "q8", revision: REVISION });
    const speech = await model;
    if (data.warm || !data.samples) return;
    let text: string;
    if (data.prompt && data.code) {
      text = await transcribeWithPrompt(speech, data.samples, data.code, data.prompt);
    } else {
      const result = await speech(data.samples, { language: data.language, task: "transcribe" });
      text = (Array.isArray(result) ? result[0]?.text : result.text)?.trim() ?? "";
    }
    self.postMessage({ text });
  } catch {
    model = undefined;
    if (!data.warm) self.postMessage({ error: true });
  }
};
