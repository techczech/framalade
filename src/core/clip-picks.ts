/** The clip-picks.json a picker (a model) writes for a source video, and what the user sends back. No Node imports. */
export interface ClipPick {
  id: string;
  rank: number;
  start_s: number;
  end_s: number;
  spoken_text: string;
  stands_alone_because?: string;
  context_gaps: string[];
  hook_title: string;
  alt_titles: string[];
  scenes?: string[];
  vertical_notes?: string;
}

export interface ClipPicksFile {
  source_video: string;
  source_duration_s?: number;
  picked_by?: { requested_model?: string; returned_model?: string; method?: string };
  clips: ClipPick[];
}

/** One row of what the user sent: build it (with this title) or skip it. */
export interface ClipChoice {
  id: string;
  build: boolean;
  title?: string;
}

export interface ClipSession {
  id: string;
  createdAt: string;
  status: "waiting" | "sent" | "dismissed";
  picksPath: string;
  /** The source video on this computer. */
  videoPath: string;
  picks: ClipPicksFile;
  choices?: ClipChoice[];
  sentAt?: string;
  listenedAt?: string;
  /** Sent by the HTTP API. */
  listening?: boolean;
}

const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isStrList = (x: unknown): x is string[] => Array.isArray(x) && x.every(isStr);
const isObj = (x: unknown): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x);

/** Checks the file's shape, every field's type included; returns the problems, empty when it is usable. */
export function validateClipPicks(x: unknown): string[] {
  const bad: string[] = [];
  if (!isObj(x)) return ["The file is not a JSON object"];
  if (!isStr(x.source_video) || !x.source_video) bad.push("source_video must be a path");
  if (x.source_duration_s !== undefined && !isNum(x.source_duration_s)) bad.push("source_duration_s must be a number");
  if (x.picked_by !== undefined && !isObj(x.picked_by)) bad.push("picked_by must be an object");
  else if (isObj(x.picked_by)) for (const k of ["requested_model", "returned_model", "method"]) if (x.picked_by[k] !== undefined && !isStr(x.picked_by[k])) bad.push(`picked_by.${k} must be a string`);
  if (!Array.isArray(x.clips) || !x.clips.length) return [...bad, "clips must be a non-empty list"];
  const seen = new Set<string>();
  x.clips.forEach((c: unknown, i: number) => {
    const at = `clips[${i}]`;
    if (!isObj(c)) return void bad.push(`${at} must be an object`);
    if (!isStr(c.id) || !c.id) bad.push(`${at}.id must be a string`);
    else if (seen.has(c.id)) bad.push(`${at}.id "${c.id}" is used twice`);
    else seen.add(c.id);
    if (!isNum(c.start_s) || !isNum(c.end_s) || !(c.end_s > c.start_s) || c.start_s < 0) bad.push(`${at} needs numbers with 0 <= start_s < end_s`);
    if (!isStr(c.hook_title)) bad.push(`${at}.hook_title must be a string`);
    if (c.rank !== undefined && !isNum(c.rank)) bad.push(`${at}.rank must be a number`);
    for (const k of ["spoken_text", "stands_alone_because", "vertical_notes"]) if (c[k] !== undefined && !isStr(c[k])) bad.push(`${at}.${k} must be a string`);
    for (const k of ["context_gaps", "alt_titles", "scenes"]) if (c[k] !== undefined && !isStrList(c[k])) bad.push(`${at}.${k} must be a list of strings`);
  });
  return bad;
}

/** Builds the safe shape from a file that passed validateClipPicks: only known fields, lists and strings always present, titles unique. */
export function normaliseClips(f: ClipPicksFile): ClipPicksFile {
  const by = isObj(f.picked_by) ? f.picked_by : undefined;
  const pickedBy = by ? { requested_model: by.requested_model, returned_model: by.returned_model, method: by.method } : undefined;
  return {
    source_video: f.source_video,
    ...(isNum(f.source_duration_s) ? { source_duration_s: f.source_duration_s } : {}),
    ...(pickedBy ? { picked_by: pickedBy as ClipPicksFile["picked_by"] } : {}),
    clips: f.clips.map((c) => ({
      id: c.id,
      rank: isNum(c.rank) ? c.rank : 0,
      start_s: c.start_s,
      end_s: c.end_s,
      spoken_text: isStr(c.spoken_text) ? c.spoken_text : "",
      ...(isStr(c.stands_alone_because) ? { stands_alone_because: c.stands_alone_because } : {}),
      context_gaps: isStrList(c.context_gaps) ? c.context_gaps : [],
      hook_title: c.hook_title,
      alt_titles: [...new Set(isStrList(c.alt_titles) ? c.alt_titles : [])].filter((t) => t !== c.hook_title),
      ...(isStrList(c.scenes) ? { scenes: c.scenes } : {}),
      ...(isStr(c.vertical_notes) ? { vertical_notes: c.vertical_notes } : {}),
    })),
  };
}

/** A session as the page may see it: no path on this computer. */
export type ClipSessionView = Omit<ClipSession, "videoPath" | "picksPath" | "picks"> & { picks: Omit<ClipPicksFile, "source_video"> };

export function clipSessionView(s: ClipSession, listening: boolean): ClipSessionView {
  const { videoPath: _v, picksPath: _p, picks, ...rest } = s;
  const { source_video: _s, ...safePicks } = picks;
  return { ...rest, picks: safePicks, listening };
}

/** What the agent receives: the chosen clips with the chosen titles, and the ids skipped. */
export function chosenClips(session: ClipSession) {
  const byId = new Map(session.picks.clips.map((c) => [c.id, c]));
  const choices = session.choices ?? [];
  const build = choices.filter((c) => c.build).flatMap((c) => {
    const clip = byId.get(c.id);
    return clip ? [{ ...clip, title: c.title?.trim() || clip.hook_title }] : [];
  });
  return { sourceVideo: session.videoPath, build, skipped: choices.filter((c) => !c.build).map((c) => c.id) };
}
