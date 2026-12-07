import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { isTranscriptError, parseTranscript, type Transcript } from "../core/transcript.ts";
import type { Store } from "../core/store.ts";
import type { TranscriptionStatus } from "../core/types.ts";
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
};
const COHERE_LANGUAGES = new Set("ar de el en es fr it ja ko nl pl pt vi zh".split(" "));
const COHERE_SCRIPT = path.join(packageRoot, "scripts", "cohere-transcribe.py");

/** Best first: a bigger model hears names and quiet speech better, and turbo is still quick. */
const MODEL_RANK = ["large-v3-turbo", "large-v3", "large", "medium", "small", "base", "tiny"];

const modelsDir = () => path.join(dataDir(), "models");

function onPath(cmd: string): string | undefined {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { encoding: "utf8" });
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

function findCohereRuntime(): { command: string; args: string[] } | undefined {
  const configured = env("COHERE_PYTHON");
  if (configured === "off") return undefined;
  if (configured) {
    const command = fs.existsSync(configured) ? configured : onPath(configured);
    return command ? { command, args: [] } : undefined;
  }
  const uv = onPath("uv");
  return uv ? { command: uv, args: ["run", "--no-project", "--script"] } : undefined;
}

function cachedCohereModel(): string | undefined {
  const hfHome = process.env.HF_HOME || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "huggingface");
  const hub = process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE || path.join(hfHome, "hub");
  const modelDir = "models--" + COHERE_MODEL.id.replace("/", "--");
  const snapshot = path.resolve(hub.replace(/^~(?=$|[/\\])/, os.homedir()), modelDir, "snapshots", COHERE_MODEL.revision);
  const files = ["model.safetensors", "config.json", "processor_config.json", "tokenizer.json", "tokenizer_config.json"];
  return files.every((file) => fs.existsSync(path.join(snapshot, file))) ? snapshot : undefined;
}

const multilingual = (model: string) => !/\.en[.-]/.test(path.basename(model));
const supportsCohere = (language?: string) => !language || COHERE_LANGUAGES.has(language);

function configuredLanguage(): string | undefined {
  const language = env("TRANSCRIPT_LANGUAGE")?.trim().toLowerCase();
  return language === "auto" ? undefined : language || undefined;
}

type Running = Extract<TranscriptionStatus, { state: "running" }>;
type Job = Extract<TranscriptionStatus, { state: "queued" | "running" | "failed" }>;

/** Transcribes versions without an attached transcript on this computer, one at a time. */
export function createTranscriber(store: Store) {
  const jobs = new Map<string, Job>();
  const queue: { id: string; n: number }[] = [];
  let busy = false;
  let tool: { whisper?: string; model?: string; multilingualModel?: string; cohere?: ReturnType<typeof findCohereRuntime>; checked: number } | undefined;

  const tools = () => {
    // Re-checked now and then, so installing a tool or model doesn't need a restart.
    if (!tool || Date.now() - tool.checked > 10_000) {
      const model = findModel();
      const multilingualModel = model && !multilingual(model) ? findModel(true) : model;
      tool = { whisper: findWhisper(), model, multilingualModel, cohere: findCohereRuntime(), checked: Date.now() };
    }
    return tool;
  };

  async function status(id: string, n: number): Promise<TranscriptionStatus> {
    const review = await store.getReview(id);
    const version = review.versions.find((v) => v.number === n);
    if (!version || version.panels?.length) return { state: "unavailable" };
    if (version.transcript) return { state: "done", local: !version.transcript.sourcePath };
    const job = jobs.get(`${id}:${n}`);
    if (job) return job;
    const { whisper, model, multilingualModel, cohere } = tools();
    const ffmpeg = hasFfmpeg();
    if (!ffmpeg) return { state: "no-tool", ffmpeg };
    const language = configuredLanguage();
    if (cohere && ((whisper && multilingualModel) || supportsCohere(language))) {
      return cachedCohereModel() ? { state: "ready" } : { state: "no-model", engine: "Cohere Transcribe 2", modelSize: COHERE_MODEL.size };
    }
    if (!whisper) return { state: "no-tool", ffmpeg };
    if (!(language && language !== "en" ? multilingualModel : model)) return { state: "no-model", engine: "whisper.cpp", modelSize: SPEECH_MODEL.size };
    return { state: "ready" };
  }

  /** Queues the version. Downloads the selected speech model if needed. */
  async function start(id: string, n: number): Promise<TranscriptionStatus> {
    const key = `${id}:${n}`;
    if (jobs.get(key)?.state === "failed") jobs.delete(key);
    const s = await status(id, n);
    if ((s.state === "ready" || s.state === "no-model") && !jobs.has(key)) {
      jobs.set(key, { state: "queued" });
      queue.push({ id, n });
      void drain();
    }
    return status(id, n);
  }

  async function drain() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const { id, n } = queue.shift()!;
        const key = `${id}:${n}`;
        try {
          jobs.set(key, { state: "running" });
          await run(id, n, (state) => jobs.set(key, state));
          jobs.delete(key);
        } catch (err) {
          jobs.set(key, { state: "failed", error: err instanceof Error ? err.message : String(err) });
        }
      }
    } finally {
      busy = false;
    }
  }

  async function downloadModel(onProgress: (p: number) => void): Promise<string> {
    const dir = modelsDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, SPEECH_MODEL.file);
    const part = `${file}.part`;
    onProgress(0);
    try {
      const res = await fetch(SPEECH_MODEL.url);
      if (!res.ok || !res.body) throw new Error(`Couldn't download the speech model (HTTP ${res.status})`);
      const body = res.body as unknown as AsyncIterable<Uint8Array>;
      let got = 0;
      const total = Number(res.headers.get("content-length")) || 0;
      await pipeline(async function* () {
        for await (const chunk of body) {
          got += chunk.length;
          if (total) onProgress(got / total);
          yield chunk;
        }
      }, fs.createWriteStream(part));
      fs.renameSync(part, file);
      tool = undefined;
      return file;
    } catch (err) {
      fs.rmSync(part, { force: true });
      throw err;
    }
  }

  async function run(id: string, n: number, update: (status: Running) => void): Promise<void> {
    const review = await store.getReview(id);
    const version = review.versions.find((v) => v.number === n);
    if (version?.transcript) return;
    const video = version && (await store.videoFileFor(id, version));
    if (!video) throw new Error("The render for this version is missing");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framejam-transcribe-"));
    try {
      const wav = path.join(tmp, "audio.wav");
      const audio = await exec("ffmpeg", ["-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
      if (audio.code !== 0 && /does not contain any stream|matches no streams/i.test(audio.stderr)) return save(id, n, { words: [], paragraphs: [] });
      if (audio.code !== 0) throw new Error(`ffmpeg couldn't read the audio: ${audio.stderr.trim().split("\n").at(-1)}`);
      const { whisper, model, multilingualModel, cohere } = tools();
      const threads = String(Math.max(1, Math.min(8, os.cpus().length - 1)));
      let language = configuredLanguage();
      if (cohere && whisper && multilingualModel) {
        const detection = await exec(whisper, ["-m", multilingualModel, "-f", wav, "-t", threads, "-dl"]);
        if (detection.code === 0) language = /auto-detected language:\s*([a-z]{2,3})\b/.exec(detection.stderr)?.[1] ?? language;
      }

      const output = path.join(tmp, "words.json");
      let cohereError: string | undefined;
      if (cohere && supportsCohere(language)) {
        update({ state: "running", engine: "Cohere Transcribe 2", preparing: true });
        const cached = cachedCohereModel();
        const args = [COHERE_SCRIPT, wav, output, "--language", language ?? "auto", "--model", cached ?? COHERE_MODEL.id];
        if (!cached) args.push("--revision", COHERE_MODEL.revision);
        try {
          const res = await exec(cohere.command, [...cohere.args, ...args], (line) => {
            if (line.trim() === "cohere: transcribing") update({ state: "running", engine: "Cohere Transcribe 2" });
          });
          const transcript = readResult(res, output, "Cohere Transcribe 2");
          return save(id, n, transcript);
        } catch (err) {
          if (!whisper) throw err;
          cohereError = err instanceof Error ? err.message : String(err);
          fs.rmSync(output, { force: true });
        }
      }

      if (!whisper) {
        throw new Error(language ? `Install whisper.cpp to transcribe language “${language}”.` : "Install whisper.cpp to transcribe this video.");
      }
      let transcript: Transcript;
      try {
        const installedModel = language && language !== "en" ? multilingualModel : model;
        const whisperModel = installedModel ?? await downloadModel((p) => {
          update({ state: "running", engine: "whisper.cpp", downloading: p });
        });
        update({ state: "running", engine: "whisper.cpp", progress: 0 });
        const out = path.join(tmp, "words");
        const args = ["-m", whisperModel, "-f", wav, "-ml", "1", "-sow", "-oj", "-of", out, "-t", threads, "-pp", "-np"];
        if (multilingual(whisperModel)) args.push("-l", language ?? "auto");
        const res = await exec(whisper, args, (line) => {
          const m = /progress\s*=\s*(\d+)%/.exec(line);
          if (m) update({ state: "running", engine: "whisper.cpp", progress: Number(m[1]) / 100 });
        });
        transcript = readResult(res, output, "whisper.cpp");
      } catch (err) {
        if (!cohereError) throw err;
        throw new Error(`${cohereError}. Whisper fallback: ${err instanceof Error ? err.message : String(err)}`);
      }
      await save(id, n, transcript);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async function save(id: string, n: number, transcript: Transcript) {
    // The agent may have attached its own transcript while this ran; that one wins.
    const now = (await store.getReview(id)).versions.find((v) => v.number === n);
    if (now && !now.transcript) await store.setTranscript(id, n, transcript);
  }

  return { status, start };
}

export type Transcriber = ReturnType<typeof createTranscriber>;

function readResult(result: { code: number; stderr: string }, output: string, engine: string): Transcript {
  if (result.code !== 0 || !fs.existsSync(output)) {
    throw new Error(`${engine} failed: ${result.stderr.trim().split("\n").at(-1) || "no output"}`);
  }
  try {
    return parseTranscript(fs.readFileSync(output, "utf8"), output);
  } catch (err) {
    // Music or silence: an empty transcript, so it isn't transcribed again.
    if (!isTranscriptError(err) || !err.message.startsWith("No timed words")) throw err;
    return { words: [], paragraphs: [] };
  }
}

function exec(cmd: string, args: string[], onStderr?: (line: string) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let pending = "";
    proc.stderr.on("data", (d: Buffer) => {
      const s = d.toString();
      stderr += s;
      if (!onStderr) return;
      const lines = (pending + s).split(/[\r\n]+/);
      pending = lines.pop()!;
      for (const line of lines) onStderr(line);
    });
    proc.on("error", (err) => resolve({ code: -1, stderr: err.message }));
    proc.on("close", (code) => {
      if (pending) onStderr?.(pending);
      resolve({ code: code ?? -1, stderr });
    });
  });
}
