import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.ts";
import { JsonStore } from "../src/server/json-store.ts";
import { createTranscriber, findModel } from "../src/server/transcribe.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

/** Stands in for whisper-cli: writes whisper.cpp's JSON for two words next to `-of`. */
const FAKE_WHISPER = `#!/bin/sh
while [ $# -gt 0 ]; do
  if [ "$1" = "-dl" ]; then
    [ -n "$TEST_WHISPER_LANGUAGE" ] || exit 1
    if [ "$TEST_WHISPER_LANGUAGE" = "malformed" ]; then
      echo "auto-detected language: en" >&2
    else
      echo "whisper_full_with_state: auto-detected language: $TEST_WHISPER_LANGUAGE (p = TEST_PROBABILITY)" >&2
    fi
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
  vi.unstubAllGlobals();
  process.env = saved;
  fs.rmSync(root, { recursive: true, force: true });
});

function fixture(seconds = 1) {
  const store = new JsonStore(process.env.FRAMEJAM_HOME!);
  const video = path.join(root, "v1.mp4");
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `sine=duration=${seconds}`, "-f", "lavfi", "-i", `color=size=64x64:duration=${seconds}`, "-shortest", video]);
  const { review } = store.openReview({ title: "Talk", videoPath: video });
  return { store, id: review.id };
}

const fakeWhisper = (language = "", probability = 0.99) => {
  const file = path.join(root, "whisper-cli");
  fs.writeFileSync(file, FAKE_WHISPER.replaceAll("$TEST_WHISPER_LANGUAGE", language).replaceAll("TEST_PROBABILITY", String(probability)), { mode: 0o755 });
  return file;
};

function configureWhisper(language?: string, probability?: number) {
  process.env.FRAMEJAM_WHISPER = fakeWhisper(language, probability);
  process.env.FRAMEJAM_WHISPER_MODEL = path.join(root, "ggml-small.bin");
  fs.writeFileSync(process.env.FRAMEJAM_WHISPER_MODEL, "");
}

const cohereRepo = () => path.join(process.env.HF_HUB_CACHE!, "models--CohereLabs--cohere-transcribe-2.0");

function cacheCohere() {
  const snapshot = path.join(cohereRepo(), "snapshots", "48365bd792a8542f8a833ee468c261106a9dc80d");
  fs.mkdirSync(path.join(snapshot, "alignment_tokenizer"), { recursive: true });
  for (const file of ["model.safetensors", "config.json", "generation_config.json", "processor_config.json",
    "tokenizer.json", "tokenizer_config.json", "alignment_tokenizer/tokenizer.json", "alignment_tokenizer/tokenizer_config.json"]) {
    fs.writeFileSync(path.join(snapshot, file), "");
  }
}

function configureCohere(fail = false) {
  cacheCohere();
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

async function expectWord(t: ReturnType<typeof createTranscriber>, store: JsonStore, id: string, word: string) {
  await until(async () => (await t.status(id, 1)).state === "done");
  expect(await t.status(id, 1)).toMatchObject({ state: "done" });
  expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe(word);
}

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
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect(await t.status(id, 1)).toEqual({ state: "ready" });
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

  it("uses the configured language when Whisper would detect something else", async () => {
    configureWhisper("en");
    configureCohere();
    process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = " DE ";
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await expectWord(t, store, id, "Cohere-de");
  });

  it("requires a supported explicit language without Whisper", async () => {
    process.env.FRAMEJAM_WHISPER = path.join(root, "missing-whisper");
    const cohereRun = configureCohere();
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect(await t.start(id, 1)).toMatchObject({ state: "no-tool", reason: expect.stringContaining("FRAMEJAM_TRANSCRIPT_LANGUAGE") });
    expect(fs.existsSync(cohereRun)).toBe(false);
    process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = " en ";
    expect(await t.status(id, 1)).toEqual({ state: "ready" });
    await t.start(id, 1);
    await expectWord(t, store, id, "Cohere-en");
  });

  it.each([
    ["failed detection", "", 0.99, false],
    ["malformed detection", "malformed", 0.99, false],
    ["weak detection", "en", 0.72, false],
    ["an English-only model", "en", 0.99, true],
  ] as const)("uses installed Whisper for %s without launching Cohere", async (_case, language, p, englishOnly) => {
    configureWhisper(language, p);
    if (englishOnly) {
      const english = path.join(root, "ggml-small.en.bin");
      fs.renameSync(process.env.FRAMEJAM_WHISPER_MODEL!, english);
      process.env.FRAMEJAM_WHISPER_MODEL = english;
    }
    const cohereRun = configureCohere();
    const { store, id } = fixture();
    const t = createTranscriber(store);
    await t.start(id, 1);
    await expectWord(t, store, id, "Hello");
    expect(fs.existsSync(cohereRun)).toBe(false);
  });

  it.each([0.51, 0.99])("keeps a Czech tail away from Cohere with intro probability %s", async (probability) => {
    configureWhisper("en");
    const cli = process.env.FRAMEJAM_WHISPER!;
    const fake = fs.readFileSync(cli, "utf8").replace("while [", `printf '%s\\n' "$*" > "$0.args"
while [`).replace('  if [ "$1" = "-dl" ]; then', `  if [ "$1" = "-f" ]; then
    lang=en
    p=${probability}
    case "$2" in */language-tail.wav) lang=cs; p=0.99 ;; esac
  fi
  if [ "$1" = "-dl" ]; then`).replace("language: en (p = 0.99)", "language: $lang (p = $p)");
    fs.writeFileSync(cli, fake);
    const cohereRun = configureCohere();
    const { store, id } = fixture(40);
    const t = createTranscriber(store);
    await t.start(id, 1);
    await expectWord(t, store, id, "Hello");
    expect(fs.existsSync(cohereRun)).toBe(false);
    expect(fs.readFileSync(cli + ".args", "utf8")).toContain(probability < 0.8 ? "-l cs" : "-l auto");
  });

  it("starts installed Whisper automatically while Cohere is offered as an upgrade", async () => {
    configureWhisper("en");
    const cohereRun = configureCohere();
    fs.rmSync(cohereRepo(), { recursive: true });
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect(await t.status(id, 1)).toEqual({ state: "ready" });
    await t.start(id, 1);
    await expectWord(t, store, id, "Hello");
    expect(t.cohereStatus()).toMatchObject({ state: "available" });
    expect(fs.existsSync(cohereRun)).toBe(false);
  });

  it("shows measured download progress after explicit Cohere setup", async () => {
    configureCohere();
    fs.rmSync(cohereRepo(), { recursive: true });
    const blobs = path.join(cohereRepo(), "blobs");
    fs.mkdirSync(blobs, { recursive: true });
    const part = path.join(blobs, "fa297096a0ca09110b7d21c89a8987ed5e8bfbd377809221dd45f0da11319e30.incomplete");
    const release = path.join(root, "release-setup");
    fs.writeFileSync(process.env.FRAMEJAM_COHERE_PYTHON!, `#!/bin/sh
echo "cohere: downloading" >&2
while [ ! -f "${release}" ]; do sleep .02; done
`);
    const { store } = fixture();
    const t = createTranscriber(store);
    try {
      expect(t.cohereStatus()).toMatchObject({ state: "available" });
      expect(t.setupCohere().state).toBe("running");
      fs.closeSync(fs.openSync(part, "w"));
      fs.truncateSync(part, 2147411783);
      await until(async () => "downloading" in t.cohereStatus());
      expect(t.cohereStatus()).toMatchObject({ state: "running", downloading: 0.5 });
      cacheCohere();
      fs.writeFileSync(release, "");
      await until(async () => t.cohereStatus().state === "unavailable");
      expect(t.cohereStatus().state).toBe("unavailable");
    } finally {
      await t.shutdown();
    }
  });

  it("times out Cohere setup and permits a second explicit attempt", async () => {
    configureCohere();
    fs.rmSync(cohereRepo(), { recursive: true });
    const cli = process.env.FRAMEJAM_COHERE_PYTHON!;
    fs.writeFileSync(cli, '#!/bin/sh\nexec sleep 30\n');
    const { store } = fixture();
    const t = createTranscriber(store, { download: 250 });
    try {
      expect(t.setupCohere().state).toBe("running");
      await until(async () => t.cohereStatus().state === "failed");
      expect(t.cohereStatus()).toMatchObject({ state: "failed", error: expect.stringContaining("timed out") });
      fs.writeFileSync(cli, '#!/bin/sh\nexit 0\n');
      expect(t.setupCohere().state).toBe("running");
      cacheCohere();
      await until(async () => t.cohereStatus().state === "unavailable");
      expect(t.cohereStatus().state).toBe("unavailable");
    } finally {
      await t.shutdown();
    }
  });

  it("does not fetch a Whisper model after a ready Cohere job fails", async () => {
    process.env.FRAMEJAM_WHISPER = fakeWhisper();
    process.env.FRAMEJAM_TRANSCRIPT_LANGUAGE = "de";
    configureCohere(true);
    const fetchMock = vi.fn(() => { throw new Error("unexpected model download"); });
    vi.stubGlobal("fetch", fetchMock);
    const { store, id } = fixture();
    const t = createTranscriber(store);
    expect(await t.status(id, 1)).toEqual({ state: "ready" });
    await t.start(id, 1);
    await until(async () => (await t.status(id, 1)).state === "failed");
    expect(await t.status(id, 1)).toMatchObject({ state: "failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads Whisper only on an explicit request for that model", async () => {
    process.env.FRAMEJAM_WHISPER = fakeWhisper();
    const fetchMock = vi.fn(async () => new Response("model", { headers: { "content-length": "5" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { store, id } = fixture();
    const t = createTranscriber(store);
    const app = createApp({ store, baseUrl: "http://localhost", share: false }, t);
    const endpoint = "/api/reviews/" + id + "/versions/1/transcription";
    const post = (body: object) => app.request(endpoint, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(await (await post({})).json()).toMatchObject({ state: "no-model", engine: "whisper.cpp" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await post({ downloadModel: "whisper.cpp" })).status).toBe(200);
    await expectWord(t, store, id, "Hello");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("times out stalled inference, stops its subprocesses, advances the queue and permits retry", async () => {
    configureWhisper();
    const cli = process.env.FRAMEJAM_WHISPER!;
    const fake = fs.readFileSync(cli, "utf8").replace("while [", `if [ ! -e "$0.once" ]; then
  touch "$0.once"
  sleep 30 &
  echo "$!" > "$0.child"
  wait
fi
while [`);
    fs.writeFileSync(cli, fake);
    const { store, id } = fixture();
    const next = store.openReview({ title: "Next talk", videoPath: path.join(root, "v1.mp4") }).review.id;
    const t = createTranscriber(store, { inference: () => 250 });
    try {
      await t.start(id, 1);
      await t.start(next, 1);
      await expectWord(t, store, next, "Hello");
      expect(await t.status(id, 1)).toMatchObject({ state: "failed", error: expect.stringContaining("timed out") });
      const pid = fs.readFileSync(cli + ".child", "utf8").trim();
      const state = spawnSync("ps", ["-p", pid, "-o", "state="], { encoding: "utf8" }).stdout.trim();
      expect(state === "" || state.startsWith("Z")).toBe(true);
      await t.start(id, 1);
      await expectWord(t, store, id, "Hello");
    } finally {
      await t.shutdown();
    }
  });

  it("kills active children and cancels queued jobs on shutdown", async () => {
    configureWhisper();
    const cli = process.env.FRAMEJAM_WHISPER!;
    fs.writeFileSync(cli, '#!/bin/sh\necho "$$" > "$0.pid"\nexec sleep 30\n');
    const { store, id } = fixture();
    const next = store.openReview({ title: "Next talk", videoPath: path.join(root, "v1.mp4") }).review.id;
    const t = createTranscriber(store);
    try {
      await t.start(id, 1);
      await t.start(next, 1);
      await until(async () => fs.existsSync(cli + ".pid"));
      await t.shutdown();
      const pid = fs.readFileSync(cli + ".pid", "utf8").trim();
      expect(spawnSync("ps", ["-p", pid], { stdio: "ignore" }).status).toBe(1);
      for (const queued of [id, next]) {
        expect(await t.status(queued, 1)).toMatchObject({ state: "failed", error: expect.stringContaining("shutting down") });
      }
    } finally {
      await t.shutdown();
    }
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

  it("falls back to Whisper when Cohere times out, and doesn't retry Cohere", async () => {
    configureWhisper("en");
    const cohereRun = configureCohere();
    const cohere = process.env.FRAMEJAM_COHERE_PYTHON!;
    fs.writeFileSync(cohere, '#!/bin/sh\ntouch "$0.ran"\nexec sleep 30\n');
    const { store, id } = fixture();
    const t = createTranscriber(store, { prepare: 250 });
    try {
      await t.start(id, 1);
      await until(async () => (await t.status(id, 1)).state === "done");
      expect(store.transcriptFor(id, store.getReview(id).versions[0])?.words[0].text).toBe("Hello");
      expect(fs.existsSync(cohereRun)).toBe(true);
    } finally {
      await t.shutdown();
    }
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

it.skipIf(spawnSync("python3", ["--version"], { stdio: "ignore" }).status !== 0)(
  "keeps aligned words and logs the number of chunks missing times",
  () => {
    const helper = path.resolve("scripts/cohere-transcribe.py");
    const code = [
      "import json, runpy, sys",
      'timed_words = runpy.run_path(sys.argv[1])["timed_words"]',
      'print(json.dumps(timed_words([{"text": "keep", "timestamp": (0.1, 0.2)},',
      '    {"text": "missing", "timestamp": None}, {"text": "partial", "timestamp": (0.3, None)}])))',
    ].join("\n");
    const result = spawnSync("python3", ["-B", "-c", code, helper], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ text: "keep", start: 0.1, end: 0.2 }]);
    expect(result.stderr).toContain("skipped 2 of 3 chunks without timestamps");
  },
);
