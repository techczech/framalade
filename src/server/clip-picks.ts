import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { chosenClips, normaliseClips, validateClipPicks, type ClipChoice, type ClipPicksFile, type ClipSession } from "../core/clip-picks.ts";
import { PICK_HEARTBEAT_MS, PICK_IDLE_MS, StoreError } from "../core/store.ts";
import { VIDEO_EXTENSIONS } from "./media.ts";

/** Clip-pick sessions: a clip-picks.json shown on a page, and the user's Build/Skip choices waiting for the agent. Files in <data dir>/clip-picks. */
const dir = (root: string) => path.join(root, "clip-picks");

function file(root: string, id: string) {
  if (!/^[\w-]+$/.test(id)) throw new StoreError(`Invalid clip session id: ${id}`);
  return path.join(dir(root), `${id}.json`);
}

/** "Agent is waiting" lives in its own file's mtime, so a heartbeat from one process can never overwrite another's status change. */
const beatFile = (root: string, id: string) => path.join(dir(root), `${id}.beat`);

function save(root: string, s: ClipSession) {
  fs.mkdirSync(dir(root), { recursive: true });
  // pid alone repeats within one process, so concurrent saves would share a temp file.
  const tmp = `${file(root, s.id)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
    fs.renameSync(tmp, file(root, s.id));
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function getClipSession(root: string, id: string): ClipSession {
  let s: ClipSession;
  try {
    s = JSON.parse(fs.readFileSync(file(root, id), "utf8")) as ClipSession;
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError(`No clip session ${id}`, 404);
  }
  try {
    return { ...s, listenedAt: new Date(fs.statSync(beatFile(root, id)).mtimeMs).toISOString() };
  } catch {
    return s;
  }
}

export const isClipSessionListening = (s: ClipSession) => s.status === "waiting" && Date.now() - Date.parse(s.listenedAt ?? s.createdAt) < PICK_IDLE_MS;

/** The real path of a video file, or an error: only video files, never whatever a path or symlink points at. */
export function resolveVideo(p: string): string {
  const abs = path.resolve(p);
  let real: string;
  try {
    real = fs.realpathSync(abs);
    if (!fs.statSync(real).isFile()) throw new Error("not a file");
  } catch {
    throw new StoreError(`The source video is not at ${abs}; pass videoPath`);
  }
  if (!VIDEO_EXTENSIONS.has(path.extname(real).toLowerCase())) throw new StoreError(`The source video must be a video file (mp4, m4v, mov or webm): ${abs}`);
  return real;
}

/** Reads a clip-picks.json and starts a session. The video is the one given, else source_video (relative to the file). */
export function createClipSession(root: string, picksPath: string, videoPath?: string): ClipSession {
  const abs = path.resolve(picksPath);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (err) {
    throw new StoreError(`Could not read ${abs}: ${(err as Error).message}`);
  }
  const problems = validateClipPicks(raw);
  if (problems.length) throw new StoreError(`${abs} is not a usable clip-picks file: ${problems.slice(0, 5).join("; ")}`);
  const picks: ClipPicksFile = normaliseClips(raw as ClipPicksFile);
  const video = resolveVideo(videoPath ? videoPath : path.resolve(path.dirname(abs), picks.source_video));
  // A newer session replaces any older one still waiting, so the agent never waits on a page nobody sees.
  for (const f of fs.existsSync(dir(root)) ? fs.readdirSync(dir(root)) : []) {
    if (!f.endsWith(".json")) continue;
    try {
      const old = JSON.parse(fs.readFileSync(path.join(dir(root), f), "utf8")) as ClipSession;
      if (old.status === "waiting" && old.picksPath === abs) save(root, { ...old, status: "dismissed" });
    } catch {
      /* unreadable files are left alone */
    }
  }
  const s: ClipSession = { id: `clips-${randomBytes(5).toString("hex")}`, createdAt: new Date().toISOString(), status: "waiting", picksPath: abs, videoPath: video, picks };
  save(root, s);
  return s;
}

/** The agent is still waiting. Touches only the heartbeat file (at most every PICK_HEARTBEAT_MS), never the session. */
export function touchClipSession(root: string, id: string) {
  const s = getClipSession(root, id);
  if (s.status !== "waiting" || Date.now() - Date.parse(s.listenedAt ?? "") < PICK_HEARTBEAT_MS) return;
  fs.writeFileSync(beatFile(root, id), "");
  const now = new Date();
  fs.utimesSync(beatFile(root, id), now, now);
}

export function dismissClipSession(root: string, id: string): ClipSession {
  const s = getClipSession(root, id);
  if (s.status !== "waiting") return s;
  const done = { ...s, status: "dismissed" as const };
  save(root, done);
  return done;
}

export function sendClipChoices(root: string, id: string, choices: unknown): ClipSession {
  const s = getClipSession(root, id);
  if (s.status === "sent") throw new StoreError("These picks were already sent", 409);
  if (s.status === "dismissed") throw new StoreError("This page was closed", 409);
  const known = new Set(s.picks.clips.map((c) => c.id));
  // One row per clip, the last one sent wins; ids that are not in the file are ignored.
  const byId = new Map<string, ClipChoice>();
  for (const c of Array.isArray(choices) ? (choices as Partial<ClipChoice>[]) : []) {
    if (c && typeof c.id === "string" && known.has(c.id)) byId.set(c.id, { id: c.id, build: c.build === true, title: typeof c.title === "string" ? c.title.trim() : undefined });
  }
  const clean = [...byId.values()];
  if (!clean.some((c) => c.build)) throw new StoreError("Choose at least one clip to build");
  const done: ClipSession = { ...s, status: "sent", sentAt: new Date().toISOString(), choices: clean };
  save(root, done);
  return done;
}

export { chosenClips };
