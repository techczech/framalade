/** One spoken word, in seconds from the start of the video. */
export interface TranscriptWord {
  text: string;
  start: number;
  end: number;
}

/** What the review page shows: every word with its timing, and where paragraphs start (word indexes). */
export interface Transcript {
  words: TranscriptWord[];
  paragraphs: number[];
  /** First word of each caption line, kept from SRT and VTT cues. Without it, captions group the words themselves. */
  lines?: number[];
  /** The file timed whole lines only (word times are shared out), so captions mark the line, not the word. */
  lineTimed?: boolean;
}

/** A word while parsing: which cue it came from, and whether its time was shared out from the cue's. */
type ParsedWord = TranscriptWord & { cue?: number; spread?: boolean };

export const TRANSCRIPT_FORMATS = "an .srt or .vtt file, or JSON word timings (Whisper, whisper.cpp, Deepgram, ElevenLabs, or [{ text, start, end }] in seconds)";

class TranscriptError extends Error {}

/**
 * Reads a transcript file's text. `name` (the file name) picks SRT, VTT or JSON; without a known extension the
 * content decides. Cues without word timings are split into words, with times shared out by length.
 */
export function parseTranscript(content: string, name = ""): Transcript {
  const text = content.replace(/^\uFEFF/, "");
  const ext = name.toLowerCase().match(/\.(\w+)$/)?.[1];
  const trimmed = text.trimStart();
  let words: ParsedWord[];
  if (ext === "json" || (!ext && /^[[{]/.test(trimmed))) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new TranscriptError("The transcript isn't valid JSON");
    }
    words = fromJson(data);
  } else if (ext === "vtt" || trimmed.startsWith("WEBVTT")) {
    words = fromCues(text, true);
  } else if (ext === "srt" || !ext) {
    words = fromCues(text, false);
  } else {
    throw new TranscriptError(`Unsupported transcript file (.${ext}). Use ${TRANSCRIPT_FORMATS}`);
  }
  const parsed = normalize(words);
  if (!parsed.length) throw new TranscriptError(`No timed words found in the transcript. Use ${TRANSCRIPT_FORMATS}`);
  const clean = parsed.map(({ text, start, end }) => ({ text, start, end }));
  const transcript: Transcript = { words: clean, paragraphs: paragraphStarts(clean) };
  if (parsed[0]!.cue !== undefined) {
    transcript.lines = parsed.flatMap((w, i) => (i === 0 || w.cue !== parsed[i - 1]!.cue ? [i] : []));
    if (parsed.every((w) => w.spread)) transcript.lineTimed = true;
  }
  return transcript;
}

export function isTranscriptError(err: unknown): err is Error {
  return err instanceof TranscriptError;
}

// --- SRT and VTT ---

const CUE_TIME = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;

function clock(s: string): number {
  const parts = s.replace(",", ".").split(":").map(Number);
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function fromCues(text: string, vtt: boolean): ParsedWord[] {
  const words: ParsedWord[] = [];
  let cue = 0;
  for (const block of text.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => CUE_TIME.test(l));
    if (at < 0) continue;
    const [, from, to] = lines[at].match(CUE_TIME)!;
    const body = lines.slice(at + 1).join(" ");
    const inline = vtt && /<\d+:\d{2}/.test(body);
    const cueWords = inline ? inlineTimedWords(body, clock(from), clock(to)) : spread(stripTags(body), clock(from), clock(to));
    words.push(...cueWords.map((w) => ({ ...w, cue, spread: !inline })));
    cue++;
  }
  return words;
}

function stripTags(s: string) {
  return s
    .replace(/<[^>]*>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

/** VTT cues with a timestamp before each word (`<00:00:01.200><c>word</c>`), as YouTube writes them. */
function inlineTimedWords(body: string, start: number, end: number): TranscriptWord[] {
  const pieces: { t: number; text: string }[] = [{ t: start, text: "" }];
  for (const part of body.split(/(<\d+:\d{2}(?::\d{2})?[.,]\d{1,3}>)/)) {
    const stamp = part.match(/^<([\d:.,]+)>$/);
    if (stamp) pieces.push({ t: clock(stamp[1]), text: "" });
    else pieces.at(-1)!.text += stripTags(part);
  }
  const out: TranscriptWord[] = [];
  pieces.forEach((p, i) => {
    const next = pieces[i + 1]?.t ?? end;
    out.push(...spread(p.text, p.t, Math.max(p.t, next)));
  });
  return out;
}

/** Splits a line into words and shares its time span out by word length. */
function spread(text: string, start: number, end: number): TranscriptWord[] {
  const parts = text.split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, w) => n + w.length + 1, 0);
  let t = start;
  return parts.map((w) => {
    const len = ((w.length + 1) / total) * (end - start);
    const word = { text: w, start: t, end: t + len };
    t += len;
    return word;
  });
}

// --- JSON ---

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && !Number.isNaN(Number(v)) ? Number(v) : undefined);

function timeOf(item: Obj, key: "start" | "end"): number | undefined {
  const sec = num(item[key]) ?? num(item[`${key}Time`]) ?? num(item[`${key}_time`]) ?? num(item[`${key}Seconds`]);
  if (sec !== undefined) return sec;
  const ms = num(item[`${key}Ms`]) ?? num(item[`${key}_ms`]);
  if (ms !== undefined) return ms / 1000;
  // whisper.cpp: offsets in milliseconds.
  const offsets = item.offsets;
  if (isObj(offsets)) {
    const v = num(offsets[key === "start" ? "from" : "to"]);
    if (v !== undefined) return v / 1000;
  }
  return undefined;
}

function textOf(item: Obj): string | undefined {
  for (const k of ["punctuated_word", "text", "word", "token"]) {
    if (typeof item[k] === "string") return item[k] as string;
  }
  return undefined;
}

/** Items that are timed words or timed lines; lines are split into words. */
function fromItems(items: unknown[]): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  for (const item of items) {
    if (!isObj(item)) continue;
    // ElevenLabs marks the gaps between words and sounds like (laughs).
    if (item.type === "spacing" || item.type === "audio_event") continue;
    const nested = Array.isArray(item.words) ? item.words : undefined;
    if (nested?.length) {
      out.push(...fromItems(nested));
      continue;
    }
    const text = textOf(item);
    const start = timeOf(item, "start");
    const end = timeOf(item, "end") ?? start;
    if (text === undefined || start === undefined || end === undefined) continue;
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 1) out.push({ text: text.trim(), start, end });
    else out.push(...spread(text, start, end));
  }
  return out;
}

function fromJson(data: unknown): TranscriptWord[] {
  if (Array.isArray(data)) return fromItems(data);
  if (!isObj(data)) return [];
  // Deepgram
  const results = data.results;
  if (isObj(results) && Array.isArray(results.channels)) {
    const alt = (results.channels[0] as Obj | undefined)?.alternatives;
    const words = Array.isArray(alt) ? (alt[0] as Obj | undefined)?.words : undefined;
    if (Array.isArray(words)) return fromItems(words);
  }
  for (const key of ["words", "segments", "transcription", "captions", "cues", "chunks"]) {
    const list = data[key];
    if (Array.isArray(list) && list.length) {
      const words = fromItems(list);
      if (words.length) return words;
    }
  }
  // { transcript: {...} } or { result: {...} } wrappers
  for (const key of ["transcript", "result", "data"]) {
    if (isObj(data[key]) || Array.isArray(data[key])) {
      const words = fromJson(data[key]);
      if (words.length) return words;
    }
  }
  return [];
}

// --- Cleanup and paragraphs ---

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Sound tags transcribers add, like (whoosh), [Music] or ♪, aren't words anyone said. */
const SOUND_TAG = /^(\(.*\)|\[.*\]|[♪♫]+)$/;

function normalize(words: ParsedWord[]): ParsedWord[] {
  return words
    .map((w) => ({ ...w, text: w.text.replace(/\s+/g, " ").trim(), start: Math.max(0, w.start), end: Math.max(0, w.end) }))
    .filter((w) => w.text && !SOUND_TAG.test(w.text) && Number.isFinite(w.start) && Number.isFinite(w.end))
    .map((w) => ({ ...w, start: r3(w.start), end: r3(Math.max(w.start, w.end)) }))
    .sort((a, b) => a.start - b.start);
}

const SENTENCE_END = /[.!?…]["'”’)\]]*$/;

/**
 * Index of the first word of each paragraph. A paragraph ends at a sentence followed by a pause, or once it grows
 * long; transcripts without punctuation break on longer pauses.
 */
export function paragraphStarts(words: TranscriptWord[]): number[] {
  if (!words.length) return [];
  const punctuated = words.some((w) => SENTENCE_END.test(w.text));
  const starts = [0];
  let since = 0;
  for (let i = 1; i < words.length; i++) {
    since++;
    const gap = words[i].start - words[i - 1].end;
    const ended = SENTENCE_END.test(words[i - 1].text);
    const brk = punctuated ? ended && (gap >= 0.8 || since >= 45) : gap >= 1.2 || (since >= 60 && gap >= 0.3);
    if (brk) {
      starts.push(i);
      since = 0;
    }
  }
  return starts;
}

/** A caption line holds about this many characters, like the subtitle lines on the advent calendar videos. */
const CAPTION_CHARS = 42;

/**
 * First word of each caption line: the file's own cues when it had them, otherwise lines of up to about 42 characters
 * that end at sentences, at pauses and, once long, at commas.
 */
export function captionLines(t: Transcript): number[] {
  const { words } = t;
  if (!words.length) return [];
  if (t.lines?.length && t.lines[0] === 0 && t.lines.every((n) => n < words.length)) return t.lines;
  const starts = [0];
  let len = words[0]!.text.length;
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]!;
    const w = words[i]!;
    const gap = w.start - prev.end;
    const brk =
      len + 1 + w.text.length > CAPTION_CHARS ||
      SENTENCE_END.test(prev.text) ||
      gap >= 0.7 ||
      (gap >= 0.25 && len >= 14) ||
      (/[,;:–—]$/.test(prev.text) && len >= 24);
    if (brk) {
      starts.push(i);
      len = w.text.length;
    } else len += 1 + w.text.length;
  }
  return starts;
}

/** The words spoken between two times (any overlap counts), joined as text. */
/** Longer quotes keep their first and last half, so long ranges don't flood the feedback. */
const MAX_QUOTE_WORDS = 30;

export function wordsBetween(t: Transcript | undefined, start: number, end: number): string | undefined {
  if (!t) return undefined;
  const words = t.words.filter((w) => w.end > start && w.start < end).map((w) => w.text);
  if (!words.length) return undefined;
  if (words.length <= MAX_QUOTE_WORDS) return words.join(" ");
  const half = MAX_QUOTE_WORDS / 2;
  return `${words.slice(0, half).join(" ")} … ${words.slice(-half).join(" ")}`;
}

/** One piece of a word diff: kept, removed or added text. */
export interface DiffPart {
  op: "same" | "del" | "ins";
  text: string;
}

/** A word-level diff of a wording change, for showing it as struck-out and new words. */
export function diffWords(original: string, replacement: string): DiffPart[] {
  const a = original.split(/\s+/).filter(Boolean);
  const b = replacement.split(/\s+/).filter(Boolean);
  // Longest common subsequence; wording changes are a sentence or two, so the table stays small.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const push = (op: DiffPart["op"], word: string) => {
    const last = parts.at(-1);
    if (last?.op === op) last.text += ` ${word}`;
    else parts.push({ op, text: word });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push("same", a[i]!);
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      push("del", a[i]!);
      i++;
    } else {
      push("ins", b[j]!);
      j++;
    }
  }
  return parts;
}

/** One entry in the transcript's outline: where it starts (a word index and a time) and the words that name it. */
export interface OutlineSection {
  word: number;
  time: number;
  label: string;
}

const LABEL_WORDS = 8;

/**
 * A table of contents for the transcript: paragraphs grouped into sections of about `targetSeconds`, each starting
 * at a paragraph and named by its first words. This follows the speech's own pauses, not its topics: it is a way to
 * move around, not a summary. A section's name is a quote, so it can read oddly where a topic starts mid-sentence.
 */
export function transcriptOutline(t: Transcript, targetSeconds = 45): OutlineSection[] {
  const { words } = t;
  if (!words.length) return [];
  const starts = t.paragraphs.length ? t.paragraphs : [0];
  const out: OutlineSection[] = [];
  let last = -Infinity;
  for (const w of starts) {
    if (out.length && words[w]!.start - last < targetSeconds) continue;
    last = words[w]!.start;
    const first = words
      .slice(w, w + LABEL_WORDS)
      .map((x) => x.text)
      .join(" ")
      .replace(/[\s,;:.\-–—]+$/, "");
    out.push({ word: w, time: words[w]!.start, label: first + (w + LABEL_WORDS < words.length ? "…" : "") });
  }
  return out;
}

/** One place a search phrase occurs: the first and last word it touches (word indexes, inclusive). */
export interface TranscriptMatch {
  from: number;
  to: number;
}

/**
 * Every place `query` occurs in the transcript, ignoring case. The words are searched as one running text, so a phrase
 * matches across word breaks and part of a word matches too ("reason" finds "reasoning,"). Extra spaces in the query
 * don't matter. Matches don't overlap.
 */
export function searchTranscript(words: TranscriptWord[], query: string): TranscriptMatch[] {
  const q = query.replace(/\s+/g, " ").trim().toLowerCase();
  if (!q) return [];
  const starts: number[] = [];
  let text = "";
  for (let i = 0; i < words.length; i++) {
    if (i) text += " ";
    starts.push(text.length);
    // Lower-casing per word keeps each word's length, so character positions still map back to words.
    const w = words[i]!.text.toLowerCase();
    text += w.length === words[i]!.text.length ? w : words[i]!.text;
  }
  const wordAt = (c: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= c) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out: TranscriptMatch[] = [];
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
    out.push({ from: wordAt(at), to: wordAt(at + q.length - 1) });
  }
  return out;
}
