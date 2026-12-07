import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { isTranscriptError, parseTranscript, type Transcript } from "../core/transcript.ts";
import type { Store } from "../core/store.ts";
import type { CohereSetupStatus, TranscriptionStatus } from "../core/types.ts";
import { dataDir, env, packageRoot } from "./paths.ts";
import { hasFfmpeg } from "./thumbs.ts";

/** The model FrameJam downloads when none is installed: multilingual, accurate and fast on a laptop. */
export const SPEECH_MODEL = {
  file: "ggml-large-v3-turbo-q5_0.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
  size: "574 MB",
};

const COHERE_MODEL = {
  id: "CohereLabs/cohere-transcribe-2.0",
  revision: "48365bd792a8542f8a833ee468c261106a9dc80d",
  size: "about 4 GB",
  weights: "fa297096a0ca09110b7d21c89a8987ed5e8bfbd377809221dd45f0da11319e30",
  weightBytes: 4294823566,
};
const COHERE_LANGUAGES = new Set("ar de el en es fr it ja ko nl pl pt vi zh".split(" "));
const COHERE_SCRIPT = path.join(packageRoot, "scripts", "cohere-transcribe.py");

/** Best first: a bigger model hears names and quiet speech better, and turbo is still quick. */
const MODEL_RANK = ["large-v3-turbo", "large-v3", "large", "medium", "small", "base", "tiny"];

const modelsDir = () => path.join(dataDir(), "models");

function onPath(cmd: string): string | undefined {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { encoding: "utf8", timeout: 5000, windowsHide: true });
  return res.status === 0 ? res.stdout.split(/\r?\n/)[0]?.trim() || undefined : undefined;
}

/** whisper.cpp's command line tool (`whisper-cli`; older builds called it `whisper-cpp` or `main`). */
export function findWhisper(): string | undefined {
  const configured = env("WHISPER");
  if (configured) return fs.existsSync(configured) ? configured : onPath(configured);
  return onPath("whisper-cli") ?? onPath("whisper-cpp");
}

/** A whisper.cpp model already on this computer: FrameJam's own, or one another tool downloaded. */
export function findModel(multilingualOnly = false): string | undefined {
  const configured = env("WHISPER_MODEL");
  if (configured && (!multilingualOnly || multilingual(configured))) return fs.existsSync(configured) ? configured : undefined;
  const home = os.homedir();
  const dirs = [modelsDir(), path.join(home, ".cache", "whisper.cpp"), path.join(home, ".cache"), path.join(home, ".cache", "hyperframes", "whisper", "models")];
  const found: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/^(ggml|whisper)-.*\.bin$/.test(name) || name.includes("silero")) continue;
      if (!multilingualOnly || multilingual(name)) found.push(path.join(dir, name));
    }
  }
  const rank = (f: string) => {
    const i = MODEL_RANK.findIndex((m) => path.basename(f).includes(m));
    return i < 0 ? MODEL_RANK.length : i;
  };
  return found.sort((a, b) => rank(a) - rank(b))[0];
}

function findCohereRuntime(): Runtime | undefined {
  const configured = env("COHERE_PYTHON");
  if (configured === "off") return undefined;
  if (configured) {
    const command = fs.existsSync(configured) ? configured : onPath(configured);
    return command ? { command } : undefined;
  }
  const uv = onPath("uv");
  return uv ? { command: uv, uv: true } : undefined;
}

function cohereArgs(runtime: Runtime, offline: boolean, args: string[]): string[] {
  const run = runtime.uv ? ["run", "--no-project", ...(offline ? ["--offline"] : []), "--script"] : [];
  return [...run, COHERE_SCRIPT, ...args];
}

function cohereCacheDir(): string {
  const hfHome = process.env.HF_HOME || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "huggingface");
  const hub = process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE || path.join(hfHome, "hub");
  return path.resolve(hub.replace(/^~(?=$|[/\\])/, os.homedir()), "models--" + COHERE_MODEL.id.replace("/", "--"));
}

function cachedCohereModel(): string | undefined {
  const snapshot = path.join(cohereCacheDir(), "snapshots", COHERE_MODEL.revision);
  const files = ["model.safetensors", "config.json", "generation_config.json", "processor_config.json",
    "tokenizer.json", "tokenizer_config.json", "alignment_tokenizer/tokenizer.json", "alignment_tokenizer/tokenizer_config.json"];
  return files.every((file) => fs.existsSync(path.join(snapshot, file))) ? snapshot : undefined;
}

function cohereDownloadProgress(): number {
  // The pinned weight file accounts for nearly all of the model download.
  const blob = path.join(cohereCacheDir(), "blobs", COHERE_MODEL.weights);
  const bytes = (fs.statSync(blob, { throwIfNoEntry: false }) ?? fs.statSync(blob + ".incomplete", { throwIfNoEntry: false }))?.size ?? 0;
  return Math.min(1, bytes / COHERE_MODEL.weightBytes);
}

const multilingual = (model: string) => !/\.en[.-]/.test(path.basename(model));
const supportsCohere = (language?: string): language is string => language !== undefined && COHERE_LANGUAGES.has(language);

function configuredLanguage(): string | undefined {
  const language = env("TRANSCRIPT_LANGUAGE")?.trim().toLowerCase();
  return language === "auto" ? undefined : language || undefined;
}

const MINUTE = 60_000;
const DETECTION_WINDOW = 30;
const TIMEOUTS = {
  extract: 10 * MINUTE,
  detect: 2 * MINUTE,
  download: 90 * MINUTE,
  prepare: 5 * MINUTE,
  inference: (seconds: number) => Math.min(12 * 60 * MINUTE, 2 * MINUTE + seconds * 4000),
};

class TranscriptionTimeout extends Error {}

type Running = Extract<TranscriptionStatus, { state: "running" }>;
type Job = Extract<TranscriptionStatus, { state: "queued" | "running" | "failed" }>;
type Runtime = { command: string; uv?: boolean };

const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err);
const whisperDownload = { state: "no-model", engine: "whisper.cpp", modelSize: SPEECH_MODEL.size } as const;

/** Transcribes versions without an attached transcript on this computer, one at a time. */
export function createTranscriber(store: Store, deadlines: Partial<typeof TIMEOUTS> = {}) {
  const timeouts = { ...TIMEOUTS, ...deadlines };
  const controller = new AbortController();
  const signal = controller.signal;
  const jobs = new Map<string, Job>();
  const queue: { id: string; n: number; downloadWhisper: boolean }[] = [];
  let busy = false;
  let draining: Promise<void> | undefined;
  let settingUp: Promise<void> | undefined;
  let cohereSetup: CohereSetupStatus | undefined;
  let cohereNeedsSetup = false;
  let tool: { whisper?: string; model?: string; multilingualModel?: string; cohere?: Runtime; checked: number } | undefined;

  const tools = () => {
    // Re-checked now and then, so installing a tool or model doesn't need a restart.
    if (!tool || Date.now() - tool.checked > 10_000) {
      const model = findModel();
      const multilingualModel = model && !multilingual(model) ? findModel(true) : model;
      tool = { whisper: findWhisper(), model, multilingualModel, cohere: findCohereRuntime(), checked: Date.now() };
    }
    return tool;
  };

  function runCommand(cmd: string, args: string[], label: string, deadline: number, onStderr?: (line: string) => number | void) {
    return exec(cmd, args, signal, label, deadline, onStderr);
  }

  async function status(id: string, n: number): Promise<TranscriptionStatus> {
    const review = await store.getReview(id);
    const version = review.versions.find((v) => v.number === n);
    if (!version || version.panels?.length) return { state: "unavailable" };
    if (version.transcript) return { state: "done", local: !version.transcript.sourcePath };
    const job = jobs.get(`${id}:${n}`);
    if (job) return job;
    const { whisper, model, multilingualModel, cohere } = tools();
    if (!hasFfmpeg()) return { state: "no-tool", ffmpeg: false };
    const language = configuredLanguage();
    if (cohere && !cohereNeedsSetup && supportsCohere(language) && cachedCohereModel()) return { state: "ready" };
    if (whisper) return (language && language !== "en" ? multilingualModel : model) ? { state: "ready" } : whisperDownload;
    if (!cohere) return { state: "no-tool", ffmpeg: true };
    const reason = supportsCohere(language)
      ? "Set up Cohere Transcribe 2 below to transcribe in the language you set."
      : language
        ? `Cohere Transcribe 2 does not support language “${language}”. Whisper is needed for this language.`
        : "The language is unknown. Install whisper.cpp with a multilingual model to detect it, or set FRAMEJAM_TRANSCRIPT_LANGUAGE to the correct language code if Cohere supports it.";
    return { state: "no-tool", ffmpeg: true, reason };
  }

  /** Only an explicit Whisper download request may install a model as part of transcription. */
  async function start(id: string, n: number, downloadWhisper = false): Promise<TranscriptionStatus> {
    const key = `${id}:${n}`;
    if (signal.aborted) return { state: "failed", error: errorMessage(signal.reason) };
    if (jobs.get(key)?.state === "failed") jobs.delete(key);
    const s = await status(id, n);
    if (!signal.aborted && (s.state === "ready" || (s.state === "no-model" && downloadWhisper)) && !jobs.has(key)) {
      jobs.set(key, { state: "queued" });
      queue.push({ id, n, downloadWhisper });
      if (!busy) draining = drain();
    }
    return status(id, n);
  }

  async function drain() {
    busy = true;
    try {
      while (queue.length) {
        const { id, n, downloadWhisper } = queue.shift()!;
        const key = `${id}:${n}`;
        try {
          signal.throwIfAborted();
          jobs.set(key, { state: "running" });
          await run(id, n, downloadWhisper, (state) => jobs.set(key, state));
          jobs.delete(key);
        } catch (err) {
          jobs.set(key, { state: "failed", error: errorMessage(err) });
        }
      }
    } finally {
      busy = false;
    }
  }

  function cohereStatus(): CohereSetupStatus {
    if (cohereSetup?.state === "running" && cohereSetup.downloading !== undefined) {
      return { ...cohereSetup, downloading: cohereDownloadProgress() };
    }
    if (cohereSetup) return cohereSetup;
    const cached = cachedCohereModel();
    if (!tools().cohere || (cached && !cohereNeedsSetup)) return { state: "unavailable" };
    return { state: "available", modelSize: cached ? undefined : COHERE_MODEL.size };
  }

  function setupCohere(): CohereSetupStatus {
    const runtime = tools().cohere;
    const status = cohereStatus();
    if (runtime && !signal.aborted && (status.state === "available" || status.state === "failed")) {
      cohereSetup = { state: "running" };
      settingUp = installCohere(runtime);
    }
    return cohereStatus();
  }

  async function installCohere(runtime: Runtime) {
    try {
      const res = await runCommand(runtime.command, cohereArgs(runtime, false, [
        "--download-only", "--model", COHERE_MODEL.id, "--revision", COHERE_MODEL.revision,
      ]), "Cohere setup", timeouts.download, (line) => {
        if (line === "cohere: downloading") cohereSetup = { state: "running", downloading: 0 };
      });
      if (res.code !== 0 || !cachedCohereModel()) throw commandError(res, "Cohere setup");
      cohereNeedsSetup = false;
      cohereSetup = undefined;
    } catch (err) {
      cohereSetup = { state: "failed", error: errorMessage(err) };
    }
  }

  async function shutdown() {
    controller.abort(new Error("The transcription server is shutting down."));
    await Promise.all([draining, settingUp]);
  }

  async function downloadModel(onProgress: (p: number) => void): Promise<string> {
    const dir = modelsDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, SPEECH_MODEL.file);
    const part = `${file}.part`;
    const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(timeouts.download)]);
    onProgress(0);
    try {
      const res = await fetch(SPEECH_MODEL.url, { signal: downloadSignal });
      if (!res.ok || !res.body) throw new Error(`Couldn't download the speech model (HTTP ${res.status})`);
      const body = res.body as unknown as AsyncIterable<Uint8Array>;
      let got = 0;
      const total = Number(res.headers.get("content-length")) || 0;
      await pipeline(async function* () {
        for await (const chunk of body) {
          got += chunk.length;
          if (total) onProgress(Math.min(1, got / total));
          yield chunk;
        }
      }, fs.createWriteStream(part), { signal: downloadSignal });
      downloadSignal.throwIfAborted();
      fs.renameSync(part, file);
      tool = undefined;
      return file;
    } catch (err) {
      fs.rmSync(part, { force: true });
      signal.throwIfAborted();
      if (downloadSignal.aborted) throw new TranscriptionTimeout("Whisper model download timed out.");
      throw err;
    }
  }

  async function detectLanguage(whisper: string, model: string, wav: string, seconds: number, threads: string) {
    const detect = async (sample: string) => {
      let result: Awaited<ReturnType<typeof runCommand>>;
      try {
        result = await runCommand(whisper, ["-m", model, "-f", sample, "-t", threads, "-dl"], "Whisper language detection", timeouts.detect);
      } catch (err) {
        // A detection timeout means "language unknown": the render still goes to Whisper.
        if (signal.aborted || !(err instanceof TranscriptionTimeout)) throw err;
        return undefined;
      }
      if (result.code !== 0) return undefined;
      const match = /auto-detected language:\s*([a-z]{2,3})\s+\(p\s*=\s*(\d+(?:\.\d+)?)\)/.exec(result.stderr);
      const probability = Number(match?.[2]);
      // Reject weak guesses, particularly on music and silence. This is a routing heuristic.
      return probability >= 0.8 && probability <= 1 ? match?.[1] : undefined;
    };
    if (seconds <= DETECTION_WINDOW) return { language: await detect(wav), agree: true };

    // Whisper detects from the first 30 seconds of its input. Compare a separate
    // tail sample so an intro alone cannot select Cohere for a longer render.
    const sample = async (name: string, offset: number) => {
      const file = path.join(path.dirname(wav), `language-${name}.wav`);
      let res: Awaited<ReturnType<typeof runCommand>>;
      try {
        res = await runCommand("ffmpeg", ["-nostdin", "-v", "error", "-ss", String(offset), "-i", wav,
          "-t", String(DETECTION_WINDOW), "-c:a", "copy", file], "Audio sampling", timeouts.detect);
      } catch (err) {
        if (signal.aborted || !(err instanceof TranscriptionTimeout)) throw err;
        return undefined;
      }
      return res.code === 0 ? detect(file) : undefined;
    };
    const first = await sample("head", 0);
    const last = await sample("tail", Math.max(DETECTION_WINDOW, seconds - DETECTION_WINDOW));
    if (first && first === last) return { language: first, agree: true };
    // A confident late reading can guide Whisper when the intro was ambiguous.
    return { language: first ? undefined : last, agree: false };
  }

  async function run(id: string, n: number, downloadWhisper: boolean, update: (status: Running) => void): Promise<void> {
    const review = await store.getReview(id);
    const version = review.versions.find((v) => v.number === n);
    if (version?.transcript) return;
    const video = version && (await store.videoFileFor(id, version));
    if (!video) throw new Error("The render for this version is missing");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framejam-transcribe-"));
    try {
      const wav = path.join(tmp, "audio.wav");
      const audio = await runCommand("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000",
        "-c:a", "pcm_s16le", "-fflags", "+bitexact", wav], "Audio extraction", timeouts.extract);
      if (audio.code !== 0 && /does not contain any stream|matches no streams/i.test(audio.stderr)) return save(id, n, { words: [], paragraphs: [] });
      if (audio.code !== 0) throw commandError(audio, "Audio extraction");
      const seconds = Math.max(0, fs.statSync(wav).size - 44) / (16000 * 2);
      const inferenceDeadline = timeouts.inference(seconds);
      const { whisper, model, multilingualModel, cohere } = tools();
      const threads = String(Math.max(1, Math.min(8, os.cpus().length - 1)));
      const cached = cohere && !cohereNeedsSetup && !downloadWhisper ? cachedCohereModel() : undefined;
      let language = configuredLanguage();
      let cohereLanguage = language;
      if (!language && cached && whisper && multilingualModel) {
        const detected = await detectLanguage(whisper, multilingualModel, wav, seconds, threads);
        language = detected.language;
        cohereLanguage = detected.agree ? language : undefined;
      }

      const output = path.join(tmp, "words.json");
      let cohereError: string | undefined;
      if (cohere && cached && supportsCohere(cohereLanguage)) {
        update({ state: "running", engine: "Cohere Transcribe 2", preparing: true });
        let transcribing = false;
        let transcript: Transcript | undefined;
        try {
          const args = cohereArgs(cohere, true, [wav, output, "--language", cohereLanguage, "--model", cached]);
          const res = await runCommand(cohere.command, args, "Cohere transcription", timeouts.prepare, (line) => {
            if (line.startsWith("cohere: skipped ")) console.warn(line);
            if (line === "cohere: transcribing" && !transcribing) {
              transcribing = true;
              update({ state: "running", engine: "Cohere Transcribe 2" });
              return inferenceDeadline;
            }
          });
          transcript = readResult(res, output, "Cohere Transcribe 2");
        } catch (err) {
          if (signal.aborted) throw err;
          // A timeout is a Cohere failure like any other: fall back to Whisper, and don't
          // retry Cohere automatically (it would time out again on this render).
          if (err instanceof TranscriptionTimeout || (cohere.uv && !transcribing)) cohereNeedsSetup = true;
          if (!whisper) throw err;
          cohereError = errorMessage(err);
          fs.rmSync(output, { force: true });
        }
        if (transcript) return save(id, n, transcript);
      }

      if (!whisper) throw new Error("Install whisper.cpp to transcribe this video.");
      let transcript: Transcript;
      try {
        const installedModel = language && language !== "en" ? multilingualModel : model;
        if (!installedModel && !downloadWhisper) throw new Error("Whisper needs an installed model for this language");
        const whisperModel = installedModel ?? await downloadModel((p) => {
          update({ state: "running", engine: "whisper.cpp", downloading: p });
        });
        update({ state: "running", engine: "whisper.cpp", progress: 0 });
        const out = path.join(tmp, "words");
        const args = ["-m", whisperModel, "-f", wav, "-ml", "1", "-sow", "-oj", "-of", out, "-t", threads, "-pp", "-np"];
        if (multilingual(whisperModel)) args.push("-l", language ?? "auto");
        const res = await runCommand(whisper, args, "Whisper transcription", inferenceDeadline, (line) => {
          const m = /progress\s*=\s*(\d+)%/.exec(line);
          if (m) update({ state: "running", engine: "whisper.cpp", progress: Number(m[1]) / 100 });
        });
        transcript = readResult(res, output, "whisper.cpp");
      } catch (err) {
        if (!cohereError) throw err;
        throw new Error(`${cohereError}. Whisper fallback: ${errorMessage(err)}`);
      }
      await save(id, n, transcript);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async function save(id: string, n: number, transcript: Transcript) {
    // The agent may have attached its own transcript while this ran; that one wins.
    const now = (await store.getReview(id)).versions.find((v) => v.number === n);
    signal.throwIfAborted();
    if (now && !now.transcript) await store.setTranscript(id, n, transcript);
  }

  return { status, start, cohereStatus, setupCohere, shutdown };
}

export type Transcriber = ReturnType<typeof createTranscriber>;

type CommandResult = { code: number; stderr: string };

function commandError(result: CommandResult, label: string): Error {
  return new Error(`${label} failed: ${result.stderr.trim().split("\n").at(-1) || "no output"}`);
}

function readResult(result: CommandResult, output: string, engine: string): Transcript {
  if (result.code !== 0 || !fs.existsSync(output)) throw commandError(result, engine);
  try {
    return parseTranscript(fs.readFileSync(output, "utf8"), output);
  } catch (err) {
    // Music or silence: an empty transcript, so it isn't transcribed again.
    if (!isTranscriptError(err) || !err.message.startsWith("No timed words")) throw err;
    return { words: [], paragraphs: [] };
  }
}

function exec(
  cmd: string, args: string[], signal: AbortSignal, label: string, deadline: number,
  onStderr?: (line: string) => number | void,
): Promise<CommandResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const group = process.platform !== "win32";
    // uv starts Python and may start installers. Kill their process group as well.
    const proc = spawn(cmd, args, { detached: group, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    let pending = "";
    let failure: Error | undefined;
    let timer: NodeJS.Timeout;
    const stop = (err: Error) => {
      if (failure) return;
      failure = err;
      if (proc.pid === undefined) return;
      try {
        if (group) process.kill(-proc.pid, "SIGKILL");
        else if (spawnSync("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore", timeout: 5000, windowsHide: true }).status !== 0) proc.kill("SIGKILL");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") proc.kill("SIGKILL");
      }
    };
    const abort = () => stop(signal.reason);
    const resetTimer = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => stop(new TranscriptionTimeout(`${label} timed out.`)), ms);
    };
    const reportLine = (line: string) => {
      if (failure) return;
      const nextDeadline = onStderr?.(line.trim());
      if (nextDeadline !== undefined) resetTimer(nextDeadline);
    };
    resetTimer(deadline);
    signal.addEventListener("abort", abort, { once: true });
    proc.stderr.setEncoding("utf8").on("data", (s: string) => {
      stderr = (stderr + s).slice(-65536);
      if (!onStderr) return;
      const lines = (pending + s).split(/[\r\n]+/);
      pending = lines.pop()!.slice(-65536);
      for (const line of lines) reportLine(line);
    });
    proc.on("error", (err) => { stderr = err.message; });
    proc.on("close", (code) => {
      if (pending) reportLine(pending);
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else resolve({ code: code ?? -1, stderr });
    });
  });
}
