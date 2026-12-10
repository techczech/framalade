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

/** Checks the file's shape; returns the problems, empty when it is usable. */
export function validateClipPicks(x: unknown): string[] {
  const bad: string[] = [];
  const f = x as Partial<ClipPicksFile> | null;
  if (!f || typeof f !== "object") return ["The file is not a JSON object"];
  if (typeof f.source_video !== "string" || !f.source_video) bad.push("source_video must be a path");
  if (!Array.isArray(f.clips) || !f.clips.length) return [...bad, "clips must be a non-empty list"];
  const seen = new Set<string>();
  f.clips.forEach((c, i) => {
    const at = `clips[${i}]`;
    if (typeof c?.id !== "string" || !c.id) bad.push(`${at}.id must be a string`);
    else if (seen.has(c.id)) bad.push(`${at}.id "${c.id}" is used twice`);
    else seen.add(c.id);
    if (typeof c?.start_s !== "number" || typeof c?.end_s !== "number" || !(c.end_s > c.start_s) || c.start_s < 0) bad.push(`${at} needs numbers with 0 <= start_s < end_s`);
    if (typeof c?.hook_title !== "string") bad.push(`${at}.hook_title must be a string`);
  });
  return bad;
}

/** Fills in what a lenient picker file may omit, so the page and the agent always get lists and strings. */
export function normaliseClips(f: ClipPicksFile): ClipPicksFile {
  return {
    ...f,
    clips: f.clips.map((c) => ({
      ...c,
      rank: typeof c.rank === "number" ? c.rank : 0,
      spoken_text: c.spoken_text ?? "",
      context_gaps: Array.isArray(c.context_gaps) ? c.context_gaps : [],
      alt_titles: Array.isArray(c.alt_titles) ? c.alt_titles : [],
    })),
  };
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
