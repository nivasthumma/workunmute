import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Activity, ArrowRight, AudioLines, Check, CircleCheck, ClipboardList, Clock3, KeyRound, LayoutList, LockKeyhole, Mic, NotebookPen, Search, Square, Volume2 } from "lucide-react";
import "./styles.css";
import TeamRecords from "./TeamRecords";
import { browserWhisperSupported, canPreloadWhisper, preloadWhisper, transcribeInBrowser, whisperStatus } from "./browserTranscription";

type VoiceEngine = "server-whisper" | "browser-whisper" | "speech";
const engineNames: Record<VoiceEngine, string> = {
  "server-whisper": "Whisper on this computer",
  "browser-whisper": "Whisper in this browser",
  "speech": "browser speech recognition",
};

type Task = { id: number; title: string; worker: string; completed: number; due_date?: string | null };
type TeamMember = { name: string; role: "supervisor" | "worker" };
type TeamSession = {
  enabled: boolean;
  member: TeamMember | null;
  demo?: boolean;
  publicDemoCodes?: Record<TeamMember["role"], string>;
};
type Draft =
  | { action: "assign"; title: string; worker: string }
  | { action: "complete"; task: Task };

interface Recognition {
  lang: string;
  processLocally?: boolean;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  abort(): void;
}

type RecognitionOptions = { langs: string[]; processLocally: true };
type RecognitionConstructor = {
  new (): Recognition;
  available?(options: RecognitionOptions): Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  install?(options: RecognitionOptions): Promise<boolean>;
};

const browser = window as Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
};
const SpeechRecognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;

type VoicePrompts = {
  example: string;
  completionExample: (id: number) => string;
  assignment: (worker: string, title: string) => string;
  complete: (title: string) => string;
  saved: string;
  yes: string;
  no: string;
};

const prompts: Record<string, VoicePrompts> = {
  "en-IN": {
    example: "Assign restock shelf to Meera",
    completionExample: (id) => `Task ${id} done`,
    assignment: (worker, title) => `Assign “${title}” to ${worker}?`,
    complete: (title) => `Mark “${title}” complete?`,
    saved: "Task updated.",
    yes: "confirm",
    no: "cancel",
  },
  "hi-IN": {
    example: "मीरा को शेल्फ भरने का काम दो",
    completionExample: (id) => `काम ${id} पूरा हुआ`,
    assignment: (worker, title) => `क्या ${worker} को “${title}” का काम दें?`,
    complete: (title) => `क्या “${title}” पूरा हुआ?`,
    saved: "काम अपडेट हो गया।",
    yes: "हाँ",
    no: "नहीं",
  },
  "te-IN": {
    example: "మీరా కి షెల్ఫ్ నింపే పని ఇవ్వండి",
    completionExample: (id) => `పని ${id} పూర్తయింది`,
    assignment: (worker, title) => `${worker} కి “${title}” పని ఇవ్వాలా?`,
    complete: (title) => `“${title}” పని పూర్తయిందా?`,
    saved: "పని వివరాలు నవీకరించబడ్డాయి.",
    yes: "అవును",
    no: "కాదు",
  },
};

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function api<T>(path: string, method = "GET", body?: object, signal?: AbortSignal, expectedMember?: string): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    signal,
    cache: "no-store",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(expectedMember === undefined ? {} : { "X-WorkUnmute-Member": encodeURIComponent(expectedMember) }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return undefined as T;
  return readApi<T>(response);
}

async function readApi<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, typeof result?.detail === "string" ? result.detail : "Could not reach the task service. Try again.");
  }
  if (result === null) throw new Error("The task service returned an unreadable response. Try again.");
  return result;
}

type TaskUpdate = { draft: Draft; requestId: string; dueDate?: string };

function saveTask(update: TaskUpdate, expectedMember: string, signal?: AbortSignal) {
  const { draft, requestId } = update;
  return draft.action === "assign"
    ? api<Task>("tasks", "POST", { title: draft.title, worker: draft.worker, request_id: requestId, due_date: update.dueDate || null }, signal, expectedMember)
    : api<Task>(`tasks/${draft.task.id}/complete`, "PUT", undefined, signal, expectedMember);
}

function Workspace({ member, onExpired, onLogout, signingOut }: {
  member: TeamMember | null;
  onExpired: () => void;
  onLogout: () => void;
  signingOut: boolean;
}) {
  const [language, setLanguage] = useState("en-IN");
  const [transcript, setTranscript] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [pending, setPending] = useState<TaskUpdate>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [localVoice, setLocalVoice] = useState(false);
  const [enginePreference, setEnginePreference] = useState<"auto" | "whisper" | "speech">("auto");
  const [failedEngines, setFailedEngines] = useState<VoiceEngine[]>([]);
  const [offlineOffer, setOfflineOffer] = useState(false);
  const [offlinePreparing, setOfflinePreparing] = useState(false);
  const [offlineLocales, setOfflineLocales] = useState<Record<string, string>>({});
  const [recording, setRecording] = useState<"idle" | "starting" | "active" | "transcribing">("idle");
  const localSession = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const recordingBusy = recording !== "idle";
  const voiceModel = useSyncExternalStore(whisperStatus.subscribe, whisperStatus.get);
  // Teammates' names prime Whisper, so it spells them the way the team does.
  const [teammates, setTeammates] = useState<string[]>([]);
  useEffect(() => {
    if (!member) return;
    let active = true;
    api<{ name: string }[]>("handovers/recipients")
      .then((people) => { if (active) setTeammates(people.map((person) => person.name)); })
      .catch(() => {});
    return () => { active = false; };
  }, [member?.name]);
  // Whisper is the default voice engine. Browser speech recognition is the fallback, and typing always works.
  const whisperEngines: VoiceEngine[] = [
    ...(localVoice ? ["server-whisper" as const] : []),
    ...(browserWhisperSupported ? ["browser-whisper" as const] : []),
  ];
  const speechEngines: VoiceEngine[] = SpeechRecognition ? ["speech"] : [];
  // Browser-sized Whisper models handle English well but Hindi and Telugu poorly, so those languages try the
  // browser's speech service first. Either way the other engine remains the fallback.
  const speechFirst = enginePreference === "speech" || (enginePreference === "auto" && language !== "en-IN");
  const engineOrder = speechFirst ? [...speechEngines, ...whisperEngines] : [...whisperEngines, ...speechEngines];
  const nextEngine = (failed: VoiceEngine[]) => engineOrder.find((option) => !failed.includes(option));
  const engine = nextEngine(failedEngines);
  const whisperEngine = engine === "server-whisper" || engine === "browser-whisper";
  const canSwitchEngine = whisperEngines.length > 0 && speechEngines.length > 0;

  function engineFailed(failed: VoiceEngine, reason: string) {
    const remaining = [...failedEngines, failed];
    setFailedEngines(remaining);
    const fallback = nextEngine(remaining);
    setMessage(fallback
      ? `${reason} Switched to ${engineNames[fallback]}. Click Use microphone to try again, or type your request.`
      : `${reason} Type your request instead.`);
  }

  function switchEngine(useWhisper: boolean) {
    setEnginePreference(useWhisper ? "whisper" : "speech");
    setFailedEngines([]);
    setOfflineOffer(false);
    setMessage("");
  }

  useEffect(() => {
    let active = true;
    api<{ local: boolean }>("voice").then(({ local }) => {
      if (!active) return;
      setLocalVoice(local);
      if (!local && browserWhisperSupported && canPreloadWhisper()) preloadWhisper();
    }).catch(() => {});
    return () => {
      active = false;
      localSession.current?.cancel();
    };
  }, []);
  const [micTest, setMicTest] = useState<"idle" | "starting" | "active">("idle");
  const [micLevel, setMicLevel] = useState(0);
  const micCleanup = useRef<(() => void) | null>(null);
  const testingMic = micTest !== "idle";
  const activeRecognition = useRef<Recognition | null>(null);
  const transcriptField = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<"voice" | "board" | "handovers" | "wages">(member?.role === "worker" ? "board" : "voice");
  const taskView = view === "voice" || view === "board";
  const [filter, setFilter] = useState<"all" | "open" | "due-today" | "done" | "overdue">("all");
  const [assignee, setAssignee] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const taskRevision = useRef(0);
  const queuedUpdates = useRef<TaskUpdate[]>([]);
  const [queueSize, setQueueSize] = useState(0);
  const [queueError, setQueueError] = useState("");
  const rejectedUpdate = useRef<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const prompt = prompts[language];
  const workerView = member?.role === "worker";
  const expectedMember = member?.name ?? "";
  const example = workerView
    ? prompt.completionExample(tasks.find((task) => !task.completed)?.id ?? 1)
    : prompt.example;
  const completed = tasks.filter((task) => task.completed).length;
  const open = tasks.length - completed;
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  const isOverdue = (task: Task) => !task.completed && !!task.due_date && task.due_date < today;
  const isDueToday = (task: Task) => !task.completed && task.due_date === today;
  const assignees = Array.from(new Set(tasks.map((task) => task.worker))).sort((a, b) => a.localeCompare(b));
  const visibleTasks = tasks.filter((task) => {
    const matchesStatus = filter === "all"
      || (filter === "open" && !task.completed)
      || (filter === "due-today" && isDueToday(task))
      || (filter === "overdue" && isOverdue(task))
      || (filter === "done" && !!task.completed);
    return matchesStatus && (!assignee || task.worker === assignee)
      && `${task.title} ${task.worker} #${task.id}`.toLowerCase().includes(query.trim().toLowerCase());
  });

  useEffect(() => {
    if (pending) reviewHeading.current?.focus();
  }, [pending?.requestId]);

  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    async function refreshTasks() {
      const revision = taskRevision.current;
      try {
        const records = await api<Task[]>("tasks", "GET", undefined, controller.signal, expectedMember);
        const update = queuedUpdates.current[0];
        if (update && rejectedUpdate.current !== update.requestId && !controller.signal.aborted) {
          setSyncing(true);
          try {
            const saved = await saveTask(update, expectedMember, controller.signal);
            if (controller.signal.aborted) return;
            queuedUpdates.current.shift();
            setQueueSize(queuedUpdates.current.length);
            if (queuedUpdates.current.length === 0) {
              setMessage((current) => current.startsWith("Update queued") ? "Queued task updates synced." : current);
            }
            const previous = records.findIndex((task) => task.id === saved.id);
            if (previous === -1) records.unshift(saved);
            else records[previous] = saved;
          } catch (error) {
            if (controller.signal.aborted) return;
            if (error instanceof ApiError && error.status === 401) throw error;
            if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
              rejectedUpdate.current = update.requestId;
              setQueueError(error.message);
            }
          } finally {
            if (!controller.signal.aborted) setSyncing(false);
          }
        }
        if (!controller.signal.aborted && revision === taskRevision.current) {
          setTasks(records);
          setHasSnapshot(true);
          setLoadError(false);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onExpired();
        else setLoadError(true);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(refreshTasks, 2500);
        }
      }
    }
    void refreshTasks();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [expectedMember, loadAttempt, onExpired]);

  useEffect(() => () => {
    const recognition = activeRecognition.current;
    activeRecognition.current = null;
    recognition?.abort();
    micCleanup.current?.();
    window.speechSynthesis?.cancel();
  }, []);

  function speak(text: string) {
    if (!("speechSynthesis" in window)) return;
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = language;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(speech);
  }

  function stopListening() {
    const recognition = activeRecognition.current;
    activeRecognition.current = null;
    recognition?.abort();
    setListening(false);
  }

  function stopMicTest() {
    micCleanup.current?.();
    setMicTest("idle");
    setMicLevel(0);
  }

  async function startMicTest() {
    if (micCleanup.current || activeRecognition.current || localSession.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      setMessage("Microphone testing needs a supported browser on localhost or HTTPS.");
      return;
    }
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    const cleanup = () => {
      micCleanup.current = null;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== "closed") void context.close().catch(() => {});
    };
    micCleanup.current = cleanup;
    setMicTest("starting");
    setMessage("");
    try {
      context = new AudioContext();
      const resume = context.resume();
      void resume.catch(() => {});
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (micCleanup.current !== cleanup) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      await resume;
      if (micCleanup.current !== cleanup) return;
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const update = () => {
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        setMicLevel(Math.min(100, Math.round(300 * Math.sqrt(energy / samples.length))));
        frame = requestAnimationFrame(update);
      };
      stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => {
        if (micCleanup.current !== cleanup) return;
        stopMicTest();
        setMessage("Microphone input disconnected. Reconnect it and try again.");
      }));
      setMicTest("active");
      update();
    } catch (error) {
      if (micCleanup.current !== cleanup) return;
      stopMicTest();
      const code = error instanceof Error ? error.name : "Unknown error";
      setMessage(`Could not test the microphone (${code}). Check browser permissions and the selected input.`);
    }
  }

  function answerReview(spoken: string) {
    const answer = spoken.toLowerCase().replace(/[\s.,!?।"“”]+/gu, " ").trim();
    if (answer === prompt.yes) void confirm();
    else if (answer === prompt.no) cancelReview();
    else setMessage(`Heard “${spoken}”. Say “${prompt.yes}” or “${prompt.no}”, or use the buttons.`);
  }

  async function recordLocally(target: "server-whisper" | "browser-whisper", mode: "request" | "answer" = "request") {
    if (localSession.current || micCleanup.current || activeRecognition.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setMessage("Local recording needs a supported browser on localhost or HTTPS.");
      return;
    }
    window.speechSynthesis?.cancel();
    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let timer = 0;
    const controller = new AbortController();
    const chunks: Blob[] = [];
    const release = () => {
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
    const finish = () => {
      release();
      if (localSession.current === session) {
        localSession.current = null;
        setRecording("idle");
      }
    };
    const session = {
      stop: () => { if (recorder?.state === "recording") recorder.stop(); },
      cancel: () => {
        localSession.current = null;
        controller.abort();
        session.stop();
        release();
      },
    };
    localSession.current = session;
    setRecording("starting");
    setMessage("");
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (localSession.current !== session) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64_000 });
      recorder.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data);
      };
      recorder.onerror = () => {
        if (localSession.current !== session) return;
        finish();
        setMessage("Audio recording stopped unexpectedly. Try again.");
      };
      recorder.onstop = async () => {
        release();
        if (localSession.current !== session) return;
        setRecording("transcribing");
        try {
          const type = chunks[0]?.type || recorder?.mimeType || "audio/webm";
          const audio = new Blob(chunks, { type });
          let text: string;
          if (target === "browser-whisper") {
            setMessage(whisperStatus.get().state === "ready"
              ? "Transcribing with Whisper in this browser…"
              : "Transcribing with Whisper in this browser. The first run downloads the model and can take a minute.");
            const names = [...new Set([...teammates, ...tasks.map((task) => task.worker), ...(member ? [member.name] : [])])];
            text = await transcribeInBrowser(audio, language, names, controller.signal,
              // No prompt for yes/no answers: Whisper can echo a prompt on silence, which must never confirm.
              mode === "answer" ? "" : undefined);
          } else {
            const response = await fetch(`/api/voice/transcribe?language=${encodeURIComponent(language)}`, {
              method: "POST",
              body: audio,
              headers: { "X-WorkUnmute-Member": encodeURIComponent(expectedMember) },
              signal: controller.signal,
            });
            text = (await readApi<{ text: string }>(response)).text;
          }
          if (controller.signal.aborted) return;
          if (!text.trim() || text.length > 300) {
            setMessage("Try a short, clear request or type it instead.");
            return;
          }
          if (mode === "answer") {
            answerReview(text);
            return;
          }
          setTranscript(text);
          setMessage("Check the transcript before reviewing.");
        } catch (error) {
          if (!controller.signal.aborted) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            else engineFailed(target, target === "browser-whisper"
              ? "Whisper could not load or run in this browser."
              : "Whisper on this computer could not transcribe the recording.");
          }
        } finally {
          finish();
        }
      };
      recorder.start();
      setRecording("active");
      if (target === "browser-whisper") preloadWhisper();
      timer = window.setTimeout(session.stop, 30_000);
    } catch (error) {
      if (localSession.current !== session) return;
      finish();
      const code = error instanceof Error ? error.name : "Unknown error";
      setMessage(`Could not start recording (${code}). Check your microphone permission.`);
    }
  }

  async function prepareOfflineSpeech() {
    if (!SpeechRecognition?.available || offlinePreparing) return;
    setOfflinePreparing(true);
    setMessage("Checking for an on-device speech language pack…");
    try {
      const options: RecognitionOptions = { langs: [language], processLocally: true };
      let availability = await SpeechRecognition.available(options);
      if (availability === "unavailable" && language === "en-IN") {
        options.langs = ["en-US"];
        availability = await SpeechRecognition.available(options);
      }
      if (availability === "unavailable") {
        setMessage("This browser has no on-device speech pack for this language. You can type your request.");
        return;
      }
      if (availability !== "available") {
        setMessage("Downloading the speech pack in your browser…");
        if (!await SpeechRecognition.install?.(options)) {
          setMessage("The speech pack could not be installed. Try again later or type your request.");
          return;
        }
      }
      const locale = options.langs[0];
      setOfflineLocales((current) => ({ ...current, [language]: locale }));
      setOfflineOffer(false);
      setMessage(locale === language
        ? "On-device speech is ready. Start the microphone again."
        : "On-device speech is ready using the English (US) pack. Start the microphone again.");
    } catch {
      setMessage("This browser could not set up on-device speech. You can type your request.");
    } finally {
      setOfflinePreparing(false);
    }
  }

  function listen() {
    if (!SpeechRecognition || activeRecognition.current || micCleanup.current || offlinePreparing) return;
    window.speechSynthesis?.cancel();
    const recognition = new SpeechRecognition();
    const offlineLocale = offlineLocales[language];
    recognition.lang = offlineLocale ?? language;
    if (offlineLocale) recognition.processLocally = true;
    let handled = false;
    recognition.onresult = ({ results }) => {
      if (activeRecognition.current !== recognition || handled) return;
      handled = true;
      const spoken = results[0]?.[0]?.transcript.trim() ?? "";
      if (!spoken) {
        setMessage("No speech was captured. Try again or use the controls.");
        return;
      }
      if (!pending) {
        if (spoken.length > 300) {
          setMessage("That request was too long. Try a shorter update.");
          return;
        }
        setTranscript(spoken);
        setMessage("Check the transcript before reviewing.");
        return;
      }
      answerReview(spoken);
    };
    recognition.onerror = ({ error }) => {
      if (activeRecognition.current !== recognition) return;
      handled = true;
      const guidance: Record<string, string> = {
        "not-allowed": "Microphone access is unavailable. Check this site's microphone permission and try again.",
        "service-not-allowed": "The browser blocked its speech recognition service. Check your browser settings or type your request.",
        "audio-capture": "The browser could not capture audio. Check the selected microphone in Windows Sound settings.",
        "network": "The browser could not reach its speech recognition service. Check your connection or type your request.",
        "no-speech": "No speech was detected. Check the selected input and try speaking closer to the microphone.",
        "language-not-supported": "The speech recognition service does not support the selected language.",
      };
      if (error === "network" && !offlineLocale && !SpeechRecognition.available && whisperEngines.some((option) => !failedEngines.includes(option))) {
        engineFailed("speech", "The browser's online speech service is unavailable.");
      } else if (error === "network" && !offlineLocale) {
        setOfflineOffer(true);
        setMessage("The browser's online speech service is unavailable. Try Whisper or type your request.");
      } else {
        setMessage(`${guidance[error] ?? "Voice recognition could not finish. You can type your request."} (${error || "unknown"})`);
      }
      stopListening();
    };
    recognition.onend = () => {
      if (activeRecognition.current !== recognition) return;
      activeRecognition.current = null;
      setListening(false);
      if (!handled) setMessage("No speech was captured. Try again or use the controls.");
    };
    activeRecognition.current = recognition;
    setMessage("");
    try {
      setListening(true);
      recognition.start();
    } catch {
      activeRecognition.current = null;
      setListening(false);
      setMessage("Microphone unavailable. You can use the controls below.");
    }
  }

  function review(draft: Draft) {
    const question = draft.action === "assign"
      ? prompt.assignment(draft.worker, draft.title)
      : prompt.complete(draft.task.title);
    setView("voice");
    setPending({ draft, requestId: crypto.randomUUID() });
    speak(question);
  }

  function cancelReview() {
    stopListening();
    window.speechSynthesis?.cancel();
    setPending(undefined);
    setMessage("Update canceled. You can edit the request and review it again.");
    requestAnimationFrame(() => transcriptField.current?.focus());
  }

  async function interpret() {
    if (busy || listening || pending || micCleanup.current || localSession.current || !transcript.trim()) return;
    setBusy(true);
    setMessage("");
    try {
      review(await api<Draft>("interpret", "POST", { text: transcript }, undefined, expectedMember));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      else setMessage(error instanceof Error ? error.message : "Could not review the request.");
    } finally {
      setBusy(false);
    }
  }

  function enqueueUpdate(update: TaskUpdate) {
    if (queuedUpdates.current.length >= 25) {
      setMessage("The offline queue is full. Reconnect before adding more updates.");
      return;
    }
    queuedUpdates.current.push(update);
    setQueueSize(queuedUpdates.current.length);
    setPending(undefined);
    setTranscript("");
    setMessage("Update queued in this tab. It will retry when the server is reachable.");
  }

  async function confirm() {
    if (!pending || busy) return;
    const update = pending;
    stopListening();
    setBusy(true);
    setMessage("");
    try {
      if (queuedUpdates.current.length > 0) {
        enqueueUpdate(update);
        return;
      }
      const task = await saveTask(update, expectedMember);
      taskRevision.current += 1;
      setHasSnapshot(true);
      setTasks((records) => [task, ...records.filter((record) => record.id !== task.id)]
        .sort((first, second) => second.id - first.id));
      setPending(undefined);
      setTranscript("");
      setFilter("all");
      setQuery("");
      setAssignee("");
      setMessage(prompt.saved);
      speak(prompt.saved);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      else if (error instanceof ApiError && error.status === 403) {
        setPending(undefined);
        setMessage(error.message);
      } else if (error instanceof TypeError) {
        enqueueUpdate(update);
      } else setMessage("Could not confirm the update. Retry to check or save it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="app-shell">
      <a className="skip-link" href="#top">Skip to workspace</a>
      <header className="topbar">
        <a className="brand" href="#top" onClick={() => setView(workerView ? "board" : "voice")}><span className="brand-mark"><AudioLines aria-hidden="true" /></span>WorkUnmute</a>
        <div className="workspace-account">
        <label>Voice language
          <select value={language} disabled={busy || listening || recordingBusy || !!pending || offlinePreparing} onChange={(event) => setLanguage(event.target.value)}>
            <option value="en-IN">English (India)</option>
            <option value="hi-IN">हिन्दी</option>
            <option value="te-IN">తెలుగు</option>
          </select>
        </label>
        {member && <button type="button" disabled={signingOut || busy || queueSize > 0} onClick={onLogout}>
          {signingOut ? "Signing out…" : "Sign out"}
        </button>}
        </div>
        <nav className="workspace-nav" aria-label="Workspace">
          <button className="desktop-nav" type="button" aria-pressed={taskView} aria-controls="tasks-workspace" onClick={() => setView("voice")}><LayoutList aria-hidden="true" />Tasks</button>
          <button className="mobile-nav" type="button" aria-pressed={view === "voice"} aria-controls="voice" onClick={() => setView("voice")}><Mic aria-hidden="true" />Voice desk</button>
          <button className="mobile-nav" type="button" aria-pressed={view === "board"} aria-controls="board" onClick={() => setView("board")}><LayoutList aria-hidden="true" />Task board</button>
          {member && <button type="button" aria-pressed={view === "handovers"} aria-controls="handovers" onClick={() => setView("handovers")}><NotebookPen aria-hidden="true" />Handovers</button>}
          {workerView && <button type="button" aria-pressed={view === "wages"} aria-controls="wages" onClick={() => setView("wages")}><LockKeyhole aria-hidden="true" />Wage log</button>}
        </nav>
      </header>
      <div className="content" id="top" tabIndex={-1} data-view={view}>
        <div className="intro" hidden={!taskView}>
          {member && <p className="session-label"><span aria-hidden="true" />{member.name} · {workerView ? "Worker" : "Supervisor"}</p>}
          <h1>{workerView ? "My tasks" : "Team tasks"}</h1>
          <p>{workerView ? "See what’s assigned to you and report finished work." : "Give instructions by voice and follow work through to completion."}</p>
        </div>
        <dl className="metrics" aria-label="Task overview" hidden={!taskView}>
          <div><dt><span className="metric-icon"><ClipboardList aria-hidden="true" /></span>Total tasks</dt><dd>{!hasSnapshot ? "—" : tasks.length}</dd></div>
          <div><dt><span className="metric-icon metric-open"><Clock3 aria-hidden="true" /></span>Open</dt><dd>{!hasSnapshot ? "—" : open}</dd></div>
          <div><dt><span className="metric-icon metric-done"><CircleCheck aria-hidden="true" /></span>Completed</dt><dd>{!hasSnapshot ? "—" : completed}</dd></div>
        </dl>
        <div className="workspace" id="tasks-workspace" hidden={!taskView}>
        <section id="voice" tabIndex={-1} aria-labelledby="voice-title" className="voice-panel">
          <div className={`voice-header ${listening || recording === "active" ? "is-listening" : ""}`}>
            <div className="wave" aria-hidden="true">{[11, 22, 37, 24, 15, 31, 17].map((height, index) =>
              <i key={index} style={{ height, animationDelay: `${index * 70}ms` }} />
            )}</div>
            <div>
              <h2 id="voice-title">Voice desk</h2>
              <p aria-live="polite">{recording === "active" ? "Recording…" : recording === "transcribing" ? "Transcribing locally…" : recording === "starting" ? "Starting microphone…" : listening ? "Listening…" : workerView ? "Report a completed task by voice or text." : "Assign or complete a task by voice or text."}</p>
            </div>
          </div>
          <div className="voice-body">
          <ol className="voice-steps" aria-label="Task update steps">
            <li aria-current={pending ? undefined : "step"}><span>{pending ? <Check aria-hidden="true" /> : "1"}</span>Capture</li>
            <li aria-current={pending ? "step" : undefined}><span>2</span>Review &amp; confirm</li>
          </ol>
          <div hidden={!!pending}>
          <form hidden={testingMic} aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void interpret(); }}>
            <label htmlFor="transcript">Say or type your request</label>
            <textarea id="transcript" ref={transcriptField} maxLength={300} placeholder={example} value={transcript}
              disabled={busy || listening || recordingBusy || !!pending} onChange={(event) => setTranscript(event.target.value)} />
            <div className="examples">
              <button type="button" disabled={busy || listening || recordingBusy || !!pending} onClick={() => { setTranscript(example); transcriptField.current?.focus(); }}>Try an example</button>
              <button type="button" disabled={listening || recordingBusy || busy || !!pending} onClick={startMicTest}>
                <Activity aria-hidden="true" />Test microphone
              </button>
              <span>{transcript.length}/300</span>
            </div>
            <div className="buttons">
              <button className="mic-button" type="button" onClick={engine === "server-whisper" || engine === "browser-whisper"
                  ? recording === "active" ? () => localSession.current?.stop() : () => void recordLocally(engine)
                  : listening ? stopListening : listen}
                disabled={!engine || busy || !!pending || testingMic || offlinePreparing || recording === "starting" || recording === "transcribing"}>
                {(listening && !pending) || recording === "active" ? <><Square aria-hidden="true" />Stop microphone</> : <><Mic aria-hidden="true" />Use microphone</>}
              </button>
              <button className="primary" disabled={!transcript.trim() || busy || listening || recordingBusy || !!pending || loading || testingMic}>Review request <ArrowRight aria-hidden="true" /></button>
            </div>
            {engine && <small className="voice-engine">Voice: {engineNames[engine]}.{engine === "speech" && enginePreference === "auto" && language !== "en-IN" && " It is usually more accurate for Hindi and Telugu."}{engine === "browser-whisper" && voiceModel.state === "loading" && ` Preparing the voice model (one-time download): ${voiceModel.percent}%.`}{engine === "browser-whisper" && voiceModel.state === "ready" && " Voice model ready."}{engine === "browser-whisper" && voiceModel.state === "error" && " The voice model could not load here. Try again, use browser speech, or type."}{whisperEngine && " Click Stop microphone when finished."}</small>}
            {!engine && <small>Speech input is unavailable in this browser. Type to continue.</small>}
            {!pending && canSwitchEngine && <button type="button" className="engine-switch"
              disabled={busy || listening || recordingBusy || offlinePreparing || testingMic} onClick={() => switchEngine(!whisperEngine)}>
              {whisperEngine ? "Use browser speech instead" : "Use Whisper"}
            </button>}
          </form>
          {testingMic && <div className="review">
            {micTest === "starting" ? <p>Waiting for microphone access…</p> : <>
              <label htmlFor="mic-level">Microphone input level</label>{" "}
              <meter id="mic-level" min={0} max={100} value={micLevel} />
              <p>Speak normally to check the meter. Audio stays in this tab.</p>
            </>}
            <button type="button" onClick={stopMicTest}>Stop microphone test</button>
          </div>}
          </div>
          {pending && <div className="review">
            <h3 ref={reviewHeading} tabIndex={-1}>Confirm update</h3>
            <p>{pending.draft.action === "assign"
              ? prompt.assignment(pending.draft.worker, pending.draft.title)
              : prompt.complete(pending.draft.task.title)}</p>
            {pending.draft.action === "assign" && transcript && <label className="review-transcript">Transcript
              <textarea rows={2} value={transcript} readOnly />
            </label>}
            {pending.draft.action === "assign" && <p>
              <label>Due date (optional){" "}
                <input type="date" value={pending.dueDate ?? ""} disabled={busy || listening}
                  onChange={(event) => {
                    const dueDate = event.target.value;
                    setPending((current) => current && { ...current, dueDate });
                  }} />
              </label>
            </p>}
            <div className="buttons">
              <button disabled={busy} onClick={cancelReview}>Cancel or edit</button>
              <button className="primary" disabled={busy} onClick={confirm}><Check aria-hidden="true" />Confirm</button>
              {engine === "speech" && <button disabled={busy || offlinePreparing} onClick={listening ? stopListening : listen}>
                <Volume2 aria-hidden="true" />{listening ? "Stop microphone" : "Answer by voice"}
              </button>}
              {(engine === "browser-whisper" || engine === "server-whisper") && <button
                disabled={busy || recording === "starting" || recording === "transcribing"}
                onClick={recording === "active" ? () => localSession.current?.stop() : () => void recordLocally(engine, "answer")}>
                <Volume2 aria-hidden="true" />{recording === "active" ? "Stop microphone" : recording === "transcribing" ? "Listening…" : "Answer by voice"}
              </button>}
            </div>
            {engine && <small>Say “{prompt.yes}” to save or “{prompt.no}” to cancel.</small>}
          </div>}
          <p role="status" className="feedback">{message}</p>
          {offlineOffer && engine === "speech" && SpeechRecognition?.available && !offlineLocales[language] && <button type="button" disabled={offlinePreparing || listening || busy || testingMic} onClick={() => void prepareOfflineSpeech()}>
            {offlinePreparing ? "Setting up on-device speech…" : "Try on-device speech"}
          </button>}
          </div>
        </section>
        <section id="board" tabIndex={-1} aria-labelledby="board-title" className="board-panel">
          <div className="board-heading">
            <h2 id="board-title"><LayoutList aria-hidden="true" />Task board</h2>
            <p>{workerView ? "Your open and completed assignments." : "Track assignments and filter by worker or status."}</p>
          </div>
          <div className="board-controls">
            <label className="search"><span><Search aria-hidden="true" />Search tasks</span>
              <input type="search" placeholder="Task, worker, or #ID" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            {!workerView && assignees.length > 1 && <label className="search">Assignee
              <select value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                <option value="">Everyone</option>
                {assignees.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>}
            <div className="filters" role="group" aria-label="Task status">
              {([["all", "All"], ["open", "Open"], ["due-today", "Due today"], ["overdue", "Overdue"], ["done", "Completed"]] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
              )}
            </div>
          </div>
          {loadError && <div className="empty">
            <p>{hasSnapshot ? "Updates interrupted. Showing the last available tasks." : "Could not load tasks."}</p>
            <button disabled={syncing} onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Retry loading</button>
          </div>}
          {queueSize > 0 && <div className="review" aria-label="Offline task updates">
            <p>{queueSize} task {queueSize === 1 ? "update" : "updates"} waiting to sync. Keep this tab open.</p>
            {queueError && <p>{queueError}</p>}
            <button type="button" disabled={syncing} onClick={() => {
              queuedUpdates.current.shift();
              rejectedUpdate.current = null;
              setQueueError("");
              setQueueSize(queuedUpdates.current.length);
            }}>Discard first queued update</button>
          </div>}
          {loading && <p className="empty">Loading tasks…</p>}
          {hasSnapshot && visibleTasks.length === 0 && <div className="empty">
            <strong>{tasks.length ? "No matching tasks" : "No tasks yet"}</strong>
            <p>{tasks.length ? "Try a different search or status." : "Assigned tasks will appear here."}</p>
            {tasks.length > 0 && <button onClick={() => { setQuery(""); setAssignee(""); setFilter("all"); }}>Clear filters</button>}
          </div>}
          <ul className="task-list">{visibleTasks.map((task) => <li key={task.id}>
            <span className="avatar" aria-hidden="true">{Array.from(task.worker.trim())[0]?.toUpperCase()}</span>
            <div className="task-details">
              <strong>{task.title}</strong>
              <small>#{task.id} · {task.worker}</small>
              {task.due_date && <small className={isOverdue(task) ? "deadline overdue" : isDueToday(task) ? "deadline due-today" : "deadline"}>{isDueToday(task) ? "Due today" : isOverdue(task) ? "Overdue" : "Due"} <time dateTime={task.due_date}>{task.due_date}</time></small>}
            </div>
            {task.completed ? <span className="done"><Check aria-hidden="true" />Complete</span>
              : <button disabled={busy || listening || recordingBusy || !!pending || testingMic} onClick={() => { setMessage(""); review({ action: "complete", task }); }}>Mark complete</button>}
          </li>)}</ul>
        </section>
        </div>
        {member && <TeamRecords member={member} view={view} onUnauthorized={onExpired} />}
      </div>
    </main>
  );
}

function App() {
  const [session, setSession] = useState<TeamSession>();
  const [lookup, setLookup] = useState(0);
  const [code, setCode] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const onExpired = useCallback(() => {
    setSession((current) => current?.enabled ? { ...current, member: null } : current);
    setMessage("Your session ended. Sign in again to continue.");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<TeamSession>("team", "GET", undefined, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSession(result);
    }).catch(() => {
      if (!controller.signal.aborted) setMessage("Could not check the team session.");
    });
    return () => controller.abort();
  }, [lookup]);

  async function signIn(role?: TeamMember["role"]) {
    if ((!role && !code.trim()) || working) return;
    setWorking(true);
    setMessage("");
    try {
      setSession(role
        ? await api<TeamSession>("team/demo-login", "POST", { role })
        : await api<TeamSession>("team/login", "POST", { code: code.trim() }));
      setCode("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not sign in. Try again.");
    } finally {
      setWorking(false);
    }
  }

  async function signOut() {
    setWorking(true);
    setMessage("");
    try {
      await api<void>("team/logout", "POST");
      setSession((current) => current && { ...current, member: null });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      else setMessage("Could not sign out. Try again.");
    } finally {
      setWorking(false);
    }
  }

  if (session && (!session.enabled || session.member)) {
    return <>
      <Workspace member={session.member} onExpired={onExpired} onLogout={signOut} signingOut={working} />
      {message && <p className="account-status" role="alert">{message}</p>}
    </>;
  }

  const publicDemoCodes = session?.publicDemoCodes;
  return <main className="sign-in">
    <section className="sign-in-card" aria-labelledby="sign-in-title">
      <span className="brand"><span className="brand-mark"><AudioLines aria-hidden="true" /></span>WorkUnmute</span>
      <h1 id="sign-in-title">{session ? "Sign in to your team" : "Connecting to WorkUnmute"}</h1>
      {session?.demo ? <div className="demo-sign-in" aria-busy={working}>
        <p className="sign-in-help">Choose a demo role. To try both at once, open a private window for the second role.</p>
        <button type="button" className="primary" disabled={working} onClick={() => void signIn("supervisor")}>
          <ClipboardList aria-hidden="true" />Kiran · Supervisor
        </button>
        <button type="button" disabled={working} onClick={() => void signIn("worker")}>
          <Check aria-hidden="true" />Meera · Worker
        </button>
      </div> : session ? <form aria-busy={working} onSubmit={(event) => { event.preventDefault(); void signIn(); }}>
        {publicDemoCodes ? <div className="demo-sign-in">
          <p className="sign-in-help">This is a shared public demo. Use fictional task, handover, and wage details.</p>
          <button type="button" disabled={working} onClick={() => setCode(publicDemoCodes.supervisor)}>
            Kiran · Supervisor <code>{publicDemoCodes.supervisor}</code>
          </button>
          <button type="button" disabled={working} onClick={() => setCode(publicDemoCodes.worker)}>
            Meera · Worker <code>{publicDemoCodes.worker}</code>
          </button>
        </div> : <p className="sign-in-help">Use the access code provided by your team supervisor.</p>}
        <label htmlFor="member-code">Team access code</label>
        <input id="member-code" type="password" autoComplete="current-password" value={code}
          onChange={(event) => setCode(event.target.value)} disabled={working} required />
        <button type="submit" className="primary" disabled={!code.trim() || working}>
          <KeyRound aria-hidden="true" />{working ? "Signing in…" : "Sign in"}
        </button>
      </form> : message && <button onClick={() => { setMessage(""); setLookup((attempt) => attempt + 1); }}>Retry connection</button>}
      <p className="feedback" role="status">{message || (session ? "" : "Checking your team session…")}</p>
    </section>
  </main>;
}

createRoot(document.getElementById("root")!).render(<App />);
