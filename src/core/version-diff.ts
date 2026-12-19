import type { ChangeNote, Review, ReviewComment } from "./types.ts";
import type { TranscriptWord } from "./transcript.ts";

/**
 * What changed between two versions of a video, found from their transcripts: words added, cut or reworded, passages
 * re-voiced with the same words, the agent's change notes for what the words can't show, and the user's earlier
 * comments placed at the change that answers them. Times are in the newer version unless named `old…`.
 */

/** Changes separated by this many unchanged words or fewer are one change, so a reworded sentence is one item. */
export const MERGE_GAP = 3;
/** An unchanged word whose length moved less than this (s) is the same audio. */
export const VOICE_SAME = 0.03;
/** Share of unchanged words that must be the same audio before re-voicing is looked for (one synthetic render). */
export const VOICE_RENDER = 0.8;
/** A sentence with no text change is re-voiced when this share of its words changed length. */
export const VOICE_SENTENCE = 0.3;
/** Re-voiced sentences this few words apart are one change. */
export const VOICE_GAP_WORDS = 40;
/** A re-take, or an agent's note, this close (s) to a text change belongs to that change. */
export const NEAR_CHANGE = 3;
/** A comment counts as answered by a change this close to it (s, in the newer version). */
export const COMMENT_SLACK = 2;
/** A picture-only change takes a comment this close (s): the words don't pin down when a picture was asked about. */
export const PICTURE_SLACK = 8;
/**
 * Past this many added or removed words the versions are too different to compare word by word: the diff keeps one
 * band per edit step, so memory grows with the square of the edits (2,000 is about 16 MB; real rounds stay under 1,000).
 */
export const MAX_EDITS = 2000;
/** Words of unchanged context shown either side of a change. */
const CONTEXT_WORDS = 5;

export type { ChangeNote };

export type ChangeKind = "added" | "cut" | "reworded" | "revoiced" | "picture";

/** One piece of a change's text: kept context, cut words, new words, or the same words with new audio. */
export interface ChangePart {
  op: "same" | "del" | "ins" | "voice";
  text: string;
}

export interface PlacedNote extends ChangeNote {
  /** The version the note was posted with. `time` and `end` are mapped into the newer version. */
  version: number;
}

export interface PlacedComment {
  id: string;
  version: number;
  /** The comment's time in its own version. */
  time: number;
  /** The same moment in the newer version; absent for whole-video comments. */
  mapped?: number;
  text: string;
  wholeVideo?: boolean;
}

export interface VersionChange {
  kind: ChangeKind;
  time: number;
  end: number;
  /** Where it was in the older version (absent for picture-only changes). */
  oldTime?: number;
  oldEnd?: number;
  /** A few unchanged words before and after, from the newer version (word changes only). */
  before: string;
  after: string;
  parts: ChangePart[];
  /** The new words, as [first, end) word indexes in the newer transcript (for marking them in captions). */
  inserted?: [number, number][];
  notes: PlacedNote[];
  comments: PlacedComment[];
}

export interface VersionComparison {
  from: number;
  to: number;
  /** False when either version has no transcript yet, or they are too different: only the agent's notes are listed. */
  wordsReady: boolean;
  /** The transcripts differ in more than `MAX_EDITS` words, so the words weren't compared. */
  tooDifferent?: boolean;
  changes: VersionChange[];
  /** Comments on the versions compared that no change sits near: the user checks these by eye. */
  loose: PlacedComment[];
  /** Net change in spoken length (s), newer minus older. */
  shift: number;
}

/** A run of the alignment: `equal` words, or a stretch where a[i1..i2) became b[j1..j2). */
interface Op {
  equal: boolean;
  i1: number;
  i2: number;
  j1: number;
  j2: number;
}

const normWord = (w: TranscriptWord) => (w.text ?? "").toLowerCase().replace(/[^\p{L}\p{N}_']/gu, "");

/**
 * Myers' O(ND) diff of two word lists, as runs. Only the band each step reaches is kept, so a transcript of a few
 * thousand words with a few hundred edits stays small. Null past `maxEdits`.
 */
function alignWords(a: string[], b: string[], maxEdits = MAX_EDITS): Op[] | null {
  // Common ends first: most versions differ in a few places.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length;
  const m = B.length;
  // Matched pairs (x, y) of the middle part, in order.
  const pairs: [number, number][] = [];
  if (n && m) {
    const max = n + m;
    const offset = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      if (d > maxEdits) return null;
      trace.push(v.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
        let y = x - k;
        while (x < n && y < m && A[x] === B[y]) {
          x++;
          y++;
        }
        v[offset + k] = x;
        if (x >= n && y >= m) {
          found = d;
          break;
        }
      }
    }
    // Walk back through the saved bands.
    let x = n;
    let y = m;
    for (let d = found; d > 0; d--) {
      const band = trace[d]!;
      const at = (k: number) => band[k + d + 1]!;
      const k = x - y;
      const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const prevX = at(prevK);
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) pairs.push([--x, --y]);
      x = prevX;
      y = prevY;
    }
    while (x > 0 && y > 0) pairs.push([--x, --y]);
    pairs.reverse();
  }
  // Runs over the whole lists.
  const ops: Op[] = [];
  const push = (equal: boolean, i1: number, i2: number, j1: number, j2: number) => {
    if (i1 === i2 && j1 === j2) return;
    const last = ops.at(-1);
    if (last && last.equal === equal) {
      last.i2 = i2;
      last.j2 = j2;
    } else ops.push({ equal, i1, i2, j1, j2 });
  };
  push(true, 0, pre, 0, pre);
  let i = 0;
  let j = 0;
  for (const [x, y] of pairs) {
    push(false, pre + i, pre + x, pre + j, pre + y);
    push(true, pre + x, pre + x + 1, pre + y, pre + y + 1);
    i = x + 1;
    j = y + 1;
  }
  push(false, pre + i, pre + n, pre + j, pre + m);
  push(true, pre + n, a.length, pre + m, b.length);
  return ops;
}

/** The alignment of two versions' words, kept for mapping times and finding changes. */
export interface Alignment {
  a: TranscriptWord[];
  b: TranscriptWord[];
  ops: Op[];
}

/** Null when the two differ in more than `maxEdits` words. */
export function alignTranscripts(a: TranscriptWord[], b: TranscriptWord[], maxEdits = MAX_EDITS): Alignment | null {
  const ops = alignWords(a.map(normWord), b.map(normWord), maxEdits);
  return ops ? { a, b, ops } : null;
}

const round2 = (t: number) => Math.round(t * 100) / 100;

/**
 * Maps a time in the older version to the same moment in the newer one: unchanged words that only moved in time map
 * across, and a time inside a changed passage maps to where that passage is (or was cut) in the newer version.
 */
export function mapTime({ a, b, ops }: Alignment, t: number): number {
  if (!a.length || !b.length) return t;
  let lo = 0;
  let hi = a.length - 1;
  let i = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]!.start <= t) {
      i = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const op = ops.find((o) => o.i1 <= i && i < o.i2);
  if (!op) return t;
  if (op.equal) return round2(Math.max(0, b[op.j1 + (i - op.i1)]!.start + (t - a[i]!.start)));
  return round2(op.j1 < b.length ? b[op.j1]!.start : b.at(-1)!.end);
}

const text = (ws: TranscriptWord[]) => ws.map((w) => w.text).join(" ");

/** Word changes and re-voiced passages between two transcripts, in time order. */
export function wordChanges(al: Alignment): VersionChange[] {
  const { a: A, b: B, ops } = al;
  interface Group { i1: number; i2: number; j1: number; j2: number; parts: ChangePart[]; inserted: [number, number][] }
  const groups: Group[] = [];
  for (const { equal, i1, i2, j1, j2 } of ops) {
    if (equal) continue;
    const last = groups.at(-1);
    let g: Group;
    if (last && i1 - last.i2 <= MERGE_GAP && j1 - last.j2 <= MERGE_GAP) {
      g = last;
      if (j1 > g.j2) g.parts.push({ op: "same", text: text(B.slice(g.j2, j1)) });
      g.i2 = i2;
      g.j2 = j2;
    } else {
      g = { i1, i2, j1, j2, parts: [], inserted: [] };
      groups.push(g);
    }
    if (i2 > i1) g.parts.push({ op: "del", text: text(A.slice(i1, i2)) });
    if (j2 > j1) {
      g.parts.push({ op: "ins", text: text(B.slice(j1, j2)) });
      g.inserted.push([j1, j2]);
    }
  }
  const changes: VersionChange[] = groups.map((g) => {
    const hasDel = g.parts.some((p) => p.op === "del");
    const hasIns = g.parts.some((p) => p.op === "ins");
    const at = g.j1 < B.length ? B[g.j1]!.start : (B.at(-1)?.end ?? 0);
    const oldAt = g.i1 < A.length ? A[g.i1]!.start : (A.at(-1)?.end ?? 0);
    return {
      kind: hasDel && hasIns ? "reworded" : hasIns ? "added" : "cut",
      time: round2(at),
      end: round2(g.j2 > g.j1 ? B[g.j2 - 1]!.end : at),
      oldTime: round2(oldAt),
      oldEnd: round2(g.i2 > g.i1 ? A[g.i2 - 1]!.end : oldAt),
      before: text(B.slice(Math.max(0, g.j1 - CONTEXT_WORDS), g.j1)),
      after: text(B.slice(g.j2, g.j2 + CONTEXT_WORDS)),
      parts: g.parts,
      ...(g.inserted.length ? { inserted: g.inserted } : {}),
      notes: [],
      comments: [],
    };
  });

  // Same words, new audio. Only looked for when most unchanged words kept their exact length, which holds when both
  // versions come from one synthetic-voice render with some takes replaced; human re-recordings turn it off.
  const moved = new Map<number, { moved: boolean; i: number }>();
  const changed = new Set<number>();
  let same = 0;
  let total = 0;
  for (const { equal, i1, i2, j1, j2 } of ops) {
    if (!equal) {
      for (let j = j1; j < Math.max(j2, j1 + 1); j++) changed.add(j);
      continue;
    }
    for (let k = 0; k < i2 - i1; k++) {
      const wa = A[i1 + k]!;
      const wb = B[j1 + k]!;
      const d = Math.abs(wa.end - wa.start - (wb.end - wb.start));
      total++;
      if (d < VOICE_SAME) same++;
      moved.set(j1 + k, { moved: d >= VOICE_SAME, i: i1 + k });
    }
  }
  if (total && same / total >= VOICE_RENDER) {
    const sentences: number[][] = [];
    let cur: number[] = [];
    B.forEach((w, j) => {
      cur.push(j);
      if (/[.?!]["\u201d]?$/.test(w.text)) {
        sentences.push(cur);
        cur = [];
      }
    });
    if (cur.length) sentences.push(cur);
    const nearText = (s: number[]) =>
      changes.some((c) => c.time - NEAR_CHANGE <= B[s.at(-1)!]!.end && B[s[0]!]!.start <= c.end + NEAR_CHANGE);
    const hits = sentences.filter(
      (s) => !s.some((j) => changed.has(j)) && !nearText(s) && s.filter((j) => moved.get(j)?.moved).length / s.length >= VOICE_SENTENCE,
    );
    const runs: number[][] = [];
    for (const s of hits) {
      const last = runs.at(-1);
      if (last && s[0]! - last.at(-1)! <= VOICE_GAP_WORDS) last.push(...s);
      else runs.push([...s]);
    }
    for (const r of runs) {
      const j1 = r[0]!;
      const j2 = r.at(-1)! + 1;
      const i1 = moved.get(j1)!.i;
      const i2 = moved.get(j2 - 1)!.i + 1;
      changes.push({
        kind: "revoiced",
        time: round2(B[j1]!.start),
        end: round2(B[j2 - 1]!.end),
        oldTime: round2(A[i1]!.start),
        oldEnd: round2(A[i2 - 1]!.end),
        before: "",
        after: "",
        parts: [{ op: "voice", text: text(B.slice(j1, j2)) }],
        notes: [],
        comments: [],
      });
    }
  }
  return changes.sort((x, y) => x.time - y.time);
}

export interface CompareInput {
  from: number;
  to: number;
  /** Words of each version from `from` to `to`; a missing entry means that version has no transcript yet. */
  words: Map<number, TranscriptWord[] | undefined>;
  /** Every comment on the project; those on versions `from` … `to - 1` are placed. */
  comments: ReviewComment[];
  /** The agent's change notes by version; those posted with versions after `from`, up to `to`, are placed. */
  notes: Map<number, ChangeNote[] | undefined>;
}

/** Everything the Changes tab and `get_changes` show for one pair of versions. */
export function compareVersions({ from, to, words, comments, notes }: CompareInput): VersionComparison {
  const A = words.get(from);
  const B = words.get(to);
  const aligned = new Map<number, Alignment | null>();
  const into = (v: number): Alignment | null => {
    if (!aligned.has(v)) {
      const W = words.get(v);
      aligned.set(v, W?.length && B?.length ? alignTranscripts(W, B) : null);
    }
    return aligned.get(v)!;
  };
  const both = Boolean(A?.length && B?.length);
  const tooDifferent = both && !into(from);
  const wordsReady = both && !tooDifferent;
  // A version without a transcript keeps its own times.
  const map = (v: number, t: number) => {
    const al = v === to ? undefined : into(v);
    return al ? mapTime(al, t) : t;
  };

  const changes = wordsReady ? wordChanges(into(from)!) : [];

  // The agent's notes: nested under a word change close by, or a "picture only" change of their own.
  const pictures: VersionChange[] = [];
  for (let v = from + 1; v <= to; v++) {
    for (const n of notes.get(v) ?? []) {
      const time = map(v, n.time);
      const placed: PlacedNote = { version: v, time, text: n.text, ...(n.end !== undefined ? { end: map(v, n.end) } : {}) };
      const host = changes.find((c) => c.time - NEAR_CHANGE <= time && time <= c.end + NEAR_CHANGE);
      if (host) host.notes.push(placed);
      else
        pictures.push({ kind: "picture", time, end: placed.end ?? time, before: "", after: "", parts: [], notes: [placed], comments: [] });
    }
  }
  const all = [...changes, ...pictures].sort((x, y) => x.time - y.time);

  // The user's comments on the versions compared, placed in the newer version. Re-voiced passages never claim one:
  // they are long and often sit next to an unrelated request, and "no change in the words" is then the honest place.
  const loose: PlacedComment[] = [];
  for (const c of comments) {
    if (c.version < from || c.version >= to || c.author) continue;
    const whole = c.wholeVideo || c.kind === "general";
    const item: PlacedComment = { id: c.id, version: c.version, time: c.time, text: c.text, ...(whole ? { wholeVideo: true } : { mapped: map(c.version, c.time) }) };
    if (whole) {
      loose.push(item);
      continue;
    }
    const t0 = item.mapped!;
    const t1 = c.endTime !== undefined ? map(c.version, c.endTime) : t0;
    const near = (ch: VersionChange) => t0 <= ch.end + COMMENT_SLACK && t1 >= ch.time - COMMENT_SLACK;
    const host =
      all.find((ch) => ch.kind !== "revoiced" && ch.kind !== "picture" && near(ch)) ??
      all.find((ch) => ch.kind === "picture" && Math.abs(ch.time - t0) < PICTURE_SLACK);
    if (host) host.comments.push(item);
    else loose.push(item);
  }
  // In the newer version's order; whole-video comments last.
  loose.sort((x, y) => Number(Boolean(x.wholeVideo)) - Number(Boolean(y.wholeVideo)) || (x.mapped ?? 0) - (y.mapped ?? 0));

  const shift = wordsReady ? Math.round((B!.at(-1)!.end - A!.at(-1)!.end) * 10) / 10 : 0;
  return { from, to, wordsReady, ...(tooDifferent ? { tooDifferent } : {}), changes: all, loose, shift };
}

/**
 * Which change `[` and `]` go to from the playhead at `at`: the first that starts after it, or the last that started
 * before it, wrapping round. A jump lands `lead` seconds before a change, so from there the next step moves on; while
 * the playhead still sits where the jump to `cur` left it, the step is from `cur`, so changes close together aren't skipped.
 */
export function changeFrom(times: number[], at: number, dir: 1 | -1, lead: number, cur = -1): number {
  if (!times.length) return -1;
  if (cur >= 0 && cur < times.length && Math.abs(at - Math.max(0, times[cur]! - lead)) < 0.05) return (cur + dir + times.length) % times.length;
  if (dir > 0) {
    const k = times.findIndex((t) => t > at + lead + 0.25);
    return k < 0 ? 0 : k;
  }
  let k = -1;
  times.forEach((t, j) => {
    if (t < at + lead - 0.5) k = j;
  });
  return k < 0 ? times.length - 1 : k;
}

/**
 * The version "Changes since" starts from when watching `to`: the last earlier version the user reviewed (finished, or
 * commented on), else the one before. Undefined for a first version.
 */
export function defaultSince(review: Pick<Review, "versions" | "comments">, to: number): number | undefined {
  const earlier = review.versions.filter((v) => v.number < to);
  if (!earlier.length) return undefined;
  const reviewed = earlier.filter((v) => v.sentAt || review.comments.some((c) => c.version === v.number && !c.author));
  return (reviewed.at(-1) ?? earlier.at(-1))!.number;
}

/** Compares two versions of a review, loading each transcript it needs with `words` (undefined when a version has none). */
export async function compareReviewVersions(
  review: Pick<Review, "versions" | "comments">,
  from: number,
  to: number,
  words: (version: number) => Promise<TranscriptWord[] | undefined>,
): Promise<VersionComparison> {
  const between = review.versions.filter((v) => v.number >= from && v.number <= to);
  const loaded = await Promise.all(between.map(async (v) => [v.number, v.transcript ? await words(v.number).catch(() => undefined) : undefined] as const));
  return compareVersions({
    from,
    to,
    words: new Map(loaded),
    comments: review.comments,
    notes: new Map(between.map((v) => [v.number, v.changeNotes])),
  });
}
