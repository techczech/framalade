import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonStore } from "../src/server/json-store.ts";
import { createTranscriber, findModel } from "../src/server/transcribe.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

/** Stands in for whisper-cli: writes whisper.cpp's JSON for two words next to `-of`. */
const FAKE_WHISPER = `#!/bin/sh
while [ $# -gt 0 ]; do
  if [ "$1" = "-dl" ]; then
    [ -n "$TEST_WHISPER_LANGUAGE" ] || exit 1
    echo "whisper_full_with_state: auto-detected language: $TEST_WHISPER_LANGUAGE (p = 0.99)" >&2
    exit 0
  fi
  [ "$1" = "-of" ] && out="$2"
  shift
done
echo "progress = 50%" >&2
cat > "$out.json" <<'JSON'
{"transcription":[{"offsets":{"from":0,"to":400},"text":" Hello"},{"offsets":{"from":400,"to":900},"text":" there."}]}
JSON
`;

let root: string;
let saved: NodeJS.ProcessEnv;

beforeEach(() => {
  saved = { ...process.env };
  root = fs.mkdtempSync(path.join(os.tmpdir(), "framejam-transcribe-"));
  // No real models or tools from this computer.
  process.env.HOME = path.join(root, "home");
  process.env.FRAMEJAM_HOME = path.join(root, "data");
  delete process.env.FRAMEJAM_WHISPER_MODEL;
  process.env.FRAMEJAM_COHERE_PYTHON = path.join(root, "missing-python");
  process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = "";
  process.env.HF_HUB_CACHE = path.join(root, "hf-cache");
  fs.mkdirSync(process.env.HOME, { recursive: true });
});

afterEach(() => {
  process.env = saved;
  fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const store = new JsonStore(process.env.FRAMEJAM_HOME!);
  const video = path.join(root, "v1.mp4");
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-f", "lavfi", "-i", "color=size=64x64:duration=1", "-shortest", video]);
  const { review } = store.openReview({ title: "Talk", videoPath: video });
  return { store, id: review.id };
}

const fakeWhisper = (language = "") => {
  const file = path.join(root, "whisper-cli");
  fs.writeFileSync(file, FAKE_WHISPER.replaceAll("$TEST_WHISPER_LANGUAGE", language), { mode: 0o755 });
  return file;
};

function configureWhisper(language?: string) {
  process.env.FRAMEJAM_WHISPER = fakeWhisper(language);
  process.env.FRAMEJAM_WHISPER_MODEL = path.join(root, "ggml-small.bin");
  fs.writeFileSync(process.env.FRAMEJAM_WHISPER_MODEL, "");
}

function configureCohere(fail = false) {
  const file = path.join(root, "cohere-python");
  fs.writeFileSync(file, `#!/bin/sh
touch "$0.ran"
if [ "${fail}" = "true" ]; then
  echo "Cohere failed to load" >&2
  exit 1
fi
out="$3"
shift 3
while [ $# -gt 0 ]; do [ "$1" = "--language" ] && lang="$2"; shift; done
printf '[{"text":"Cohere-%s","start":0.12,"end":0.45}]' "$lang" > "$out"
`, { mode: 0o755 });
  process.env.FRAMEJAM_COHERE_PYTHON = file;
  return file + ".ran";
}

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
};

describe("findModel", () => {
  it("prefers the most accurate model it finds", () => {
    const dir = path.join(process.env.HOME!, ".cache", "whisper.cpp");
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ["ggml-base.en.bin", "ggml-large-v3-turbo.bin", "ggml-silero-v5.bin"]) fs.writeFileSync(path.join(dir, f), "");
    expect(path.basename(findModel()!)).toBe("ggml-large-v3-turbo.bin");
  });
});

describe.skipIf(!hasFfmpeg)("local transcription", () => {
  it("asks for whisper.cpp when it isn't installed", async () => {
    process.env.FRAMEJAM_WHISPER = path.join(root, "missing-whisper");
    const { store, id } = fixture();
    expect(await createTranscriber(store).status(id, 1)).toEqual({ state: "no-tool", ffmpeg: true });
  });

  it("offers to download a model when there's none", async () => {
    process.env.FRAMEJAM_WHISPER = fakeWhisper();
    const { store, id } = fixture();
    expect((await createTranscriber(store).status(id, 1)).state).toBe("no-model");
  });

  it("transcribes the render and saves it as the version's transcript", async () => {
    process.env.FRAMEJAM_WHISPER = fakeWhisper();
    process.env.FRAMEJAM_WHISPER_MODEL = path.join(root, "ggml-small.bin");
    fs.writeFileSync(process.env.FRAMEJAM_WHISPER_MODEL, "");
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect((await t.status(id, 1)).state).toBe("ready");
    expect(["queued", "running"]).toContain((await t.start(id, 1)).state);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(await t.status(id, 1)).toEqual({ state: "done", local: true });
    const version = store.getReview(id).versions[0];
    expect(store.transcriptFor(id, version)?.words.map((w) => w.text)).toEqual(["Hello", "there."]);
  });

  it("prefers Cohere for English detected by Whisper", async () => {
    configureWhisper("en");
    configureCohere();
    process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = "cs";
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect(await t.status(id, 1)).toMatchObject({ state: "no-model", engine: "Cohere Transcribe 2" });
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words).toEqual([
      { text: "Cohere-en", start: 0.12, end: 0.45 },
    ]);
  });

  it("routes detected Czech to Whisper without starting Cohere", async () => {
    configureWhisper("cs");
    const cohereRun = configureCohere();
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Hello");
    expect(fs.existsSync(cohereRun)).toBe(false);
  });

  it("finds an installed multilingual model when Whisper is configured to use English only", async () => {
    configureWhisper("cs");
    const dir = path.join(process.env.FRAMEJAM_HOME!, "models");
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(process.env.FRAMEJAM_WHISPER_MODEL!, path.join(dir, "ggml-small.bin"));
    process.env.FRAMEJAM_WHISPER_MODEL = path.join(root, "ggml-medium.en.bin");
    fs.writeFileSync(process.env.FRAMEJAM_WHISPER_MODEL, "");
    const cohereRun = configureCohere();
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Hello");
    expect(fs.existsSync(cohereRun)).toBe(false);
  });

  it("uses the configured language when detection fails", async () => {
    configureWhisper();
    configureCohere();
    process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = " DE ";
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Cohere-de");
  });

  it("uses Cohere auto-detection when no other language source is available", async () => {
    process.env.FRAMEJAM_WHISPER = path.join(root, "missing-whisper");
    configureCohere();
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect((await t.status(id, 1)).state).toBe("no-model");
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Cohere-auto");
  });

  it("falls back to Whisper when the Cohere process fails", async () => {
    configureWhisper("en");
    const cohereRun = configureCohere(true);
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "done");
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Hello");
    expect(fs.existsSync(cohereRun)).toBe(true);
  });

  it("keeps a transcript the agent attached while it ran", async () => {
    process.env.FRAMEJAM_WHISPER = fakeWhisper();
    process.env.FRAMEJAM_WHISPER_MODEL = path.join(root, "ggml-small.bin");
    fs.writeFileSync(process.env.FRAMEJAM_WHISPER_MODEL, "");
    const { store, id } = fixture();
    store.setTranscript(id, 1, { words: [{ text: "Agent", start: 0, end: 1 }], paragraphs: [0] }, "/agent/words.json");
    const t = createTranscriber(store);
    expect(await t.start(id, 1)).toEqual({ state: "done", local: false });
    expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Agent");
  });
});
