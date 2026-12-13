import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { ReviewComment, ReviewVersion, Transcript, TranscriptionStatus, TranscriptWord } from "@/lib/api";
import { diffWords, searchTranscript, transcriptOutline } from "../../../core/transcript";
import { formatTime } from "@/lib/api";
import { crossOriginFor } from "@/lib/utils";
import type { ReviewDataSource } from "@/lib/data-source";
import { cn } from "@/lib/utils";

const cache = new Map<string, Transcript>();

/** The version's transcript, or null while loading and for versions without one. */
export function useTranscript(data: ReviewDataSource, reviewId: string, version: ReviewVersion | undefined) {
  const key = version?.transcript ? `${reviewId}:${version.number}:${version.transcript.file}:${version.transcript.words}` : null;
  const [loaded, setLoaded] = useState<{ key: string; transcript: Transcript } | null>(null);
  useEffect(() => {
    if (!key || !version || cache.has(key)) return;
    let cancelled = false;
    data
      .transcript(reviewId, version.number)
      .then((transcript) => {
        cache.set(key, transcript);
        if (!cancelled) setLoaded({ key, transcript });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data, reviewId, version, key]);
  if (!key) return null;
  return cache.get(key) ?? (loaded?.key === key ? loaded.transcript : null);
}

/** Index of the word being spoken at `t` (the last one that started), or -1 before the first. */
export function wordIndexAt(words: TranscriptWord[], t: number) {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

const FILLER = /^(u+m+|u+h+|e+r+m+|h+m+|m+h*m+|a+h+)[,.!?…]*$/i;

/** How long the transcript takes to glide to the line being said. */
const GLIDE_MS = 320;

/** The nearest ancestor that scrolls (the sidebar), or null when the page itself scrolls. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}

const VIEW_KEY = "framalade.transcript.view";
const FRAMES_KEY = "framalade.transcript.frames";
const OUTLINE_KEY = "framalade.transcript.outline";
/** Paragraph frames are grabbed for this many paragraphs at most, so a long video doesn't spend minutes seeking. */
const MAX_FRAMES = 120;

const frameCache = new Map<string, string>();

/** One small frame per time, grabbed in the browser from the video file. Null entries are still on their way. */
function useFramesAt(url: string | undefined, times: number[]) {
  const key = url ? `${url}|${times.join(",")}` : "";
  const [frames, setFrames] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!url || !times.length) return setFrames({});
    let cancelled = false;
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    const cors = crossOriginFor(url);
    if (cors) video.crossOrigin = cors;
    video.src = url;
    const seek = (t: number) =>
      new Promise<void>((resolve) => {
        video.onseeked = () => resolve();
        video.onerror = () => resolve();
        video.currentTime = t;
      });
    video.onloadeddata = async () => {
      const h = 90;
      const w = Math.round((video.videoWidth / video.videoHeight) * h) || 160;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return release();
      for (const t of times) {
        if (cancelled) return;
        const ck = `${url}@${t}`;
        let data = frameCache.get(ck);
        if (!data) {
          try {
            await seek(Math.min(t + 0.05, video.duration || t));
            ctx.drawImage(video, 0, 0, w, h);
            data = canvas.toDataURL("image/jpeg", 0.6);
          } catch {
            // A tainted canvas or an undecodable frame: no thumbnail for this paragraph, the rest still load.
            continue;
          }
          frameCache.set(ck, data);
        }
        setFrames((f) => ({ ...f, [t]: data! }));
      }
      release();
    };
    const release = () => {
      video.onloadeddata = null;
      video.removeAttribute("src");
      video.load();
    };
    return () => {
      cancelled = true;
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for url and times
  }, [key]);
  return frames;
}

function useStoredFlag(key: string) {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(key, v ? "1" : "0");
    } catch {
      /* private window */
    }
  };
  return [on, set] as const;
}

/** A wording change placed on the transcript: the words it covers, by index. */
export interface PlacedEdit {
  id: string;
  from: number;
  to: number;
  original: string;
  replacement: string;
  /** Still a draft on the open version, so it can be changed or undone. */
  editable: boolean;
}

/** Where each wording change sits in the words, by its time range. Overlapping ones after the first are left out. */
export function placeEdits(words: TranscriptWord[], comments: ReviewComment[], canEdit: boolean): PlacedEdit[] {
  const placed: PlacedEdit[] = [];
  for (const c of comments) {
    if (!c.wordEdit || c.endTime === undefined) continue;
    const from = words.findIndex((w) => w.start >= c.time - 0.02);
    if (from < 0) continue;
    let to = from;
    while (to + 1 < words.length && words[to + 1]!.start < c.endTime - 0.01) to++;
    placed.push({ id: c.id, from, to, original: c.wordEdit.original, replacement: c.wordEdit.replacement, editable: canEdit && c.status === "draft" });
  }
  placed.sort((a, b) => a.from - b.from);
  return placed.filter((e, i) => i === 0 || e.from > placed[i - 1]!.to);
}

export interface WordEditChange {
  start: number;
  end: number;
  original: string;
  /** Same as `original` when the change only undoes earlier ones. */
  replacement: string;
  /** Earlier wording changes inside the range, replaced by this one. */
  replaces: string[];
}

interface PanelProps {
  transcript: Transcript;
  time: number;
  playing: boolean;
  /** Selecting words comments on that range (only while the version is open). */
  canComment: boolean;
  range: { start: number; end: number } | null;
  onSeek(t: number): void;
  onRange(start: number, end: number): void;
  /** The version's comments; wording changes among them show in the text. */
  comments?: ReviewComment[];
  /** Typing over selected words saves a wording change. Without it, selecting only comments on the range. */
  onWordEdit?(change: WordEditChange): Promise<boolean>;
  /** Leave the selected words as a range and write an ordinary comment instead. */
  onCommentInstead?(): void;
  /** The video file, for showing a frame at the start of each paragraph. Without it the Frames switch is left out. */
  frameSource?: string;
}

interface Editing {
  from: number;
  to: number;
  /** The words as spoken. */
  original: string;
  /** The words as they read now, with earlier changes applied; what the box starts with. */
  current: string;
  replaces: string[];
}

/**
 * The transcript as paragraphs, with the user's wording changes shown in place as tracked changes (or as clean new
 * text). Click a word to jump there; select words and type over them to change them, or comment on them.
 */
export function TranscriptPanel({ transcript, time, playing, canComment, range, onSeek, onRange, comments = [], onWordEdit, onCommentInstead, frameSource }: PanelProps) {
  const { words, paragraphs } = transcript;
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const glide = useRef(0);
  // Follows playback, keeping the line being said in the middle of the panel. Scrolling by hand stops it; clicking a
  // word, pressing play or Follow video starts it again.
  const [following, setFollowing] = useState(true);
  const current = wordIndexAt(words, time);
  const speaking = current >= 0 && time < words[current].end + 0.3 ? current : -1;
  const canEdit = Boolean(onWordEdit) && canComment;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<"changes" | "clean">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "clean" ? "clean" : "changes";
    } catch {
      return "changes";
    }
  });
  const chooseView = (v: "changes" | "clean") => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private window */
    }
  };

  const [showFrames, setShowFrames] = useStoredFlag(FRAMES_KEY);
  const [showOutline, setShowOutline] = useStoredFlag(OUTLINE_KEY);
  const outline = useMemo(() => transcriptOutline(transcript), [transcript]);

  // Search: every match is highlighted, one is the current match (Enter / Shift+Enter move it), and the text can be
  // narrowed to the paragraphs that have one. While a search is on, playback doesn't move the panel.
  const [query, setQuery] = useState("");
  const [onlyMatches, setOnlyMatches] = useState(false);
  const [cur, setCur] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = query.trim().length > 0;
  const searchingRef = useRef(searching);
  searchingRef.current = searching;
  const matches = useMemo(() => searchTranscript(words, query), [words, query]);
  const hits = useMemo(() => {
    const set = new Set<number>();
    for (const m of matches) for (let i = m.from; i <= m.to; i++) set.add(i);
    return set;
  }, [matches]);

  const edits = useMemo(() => placeEdits(words, comments, canEdit), [words, comments, canEdit]);
  const editAt = useMemo(() => new Map(edits.map((e) => [e.from, e])), [edits]);

  const blocks = useMemo(() => {
    const starts = paragraphs.length ? paragraphs : [0];
    return starts.map((s, i) => ({ from: s, to: starts[i + 1] ?? words.length }));
  }, [paragraphs, words.length]);

  const frameTimes = useMemo(() => (showFrames && frameSource ? blocks.slice(0, MAX_FRAMES).map((b) => words[b.from]!.start) : []), [showFrames, frameSource, blocks, words]);
  const frames = useFramesAt(frameSource, frameTimes);

  // Thousands of words: they render once, and the spoken one is marked directly instead of re-rendering every frame.
  const rangeStart = range?.start;
  const rangeEnd = range?.end;
  const body = useMemo(() => {
    const out: ReactNode[] = [];
    let skipTo = -1;
    for (const b of blocks) {
      if (onlyMatches && hits.size) {
        let any = false;
        for (let i = b.from; i < b.to && !any; i++) any = hits.has(i);
        if (!any) continue;
      }
      const parts: ReactNode[] = [];
      for (let i = b.from; i < b.to; i++) {
        if (i <= skipTo) continue;
        if (editing && i === editing.from) {
          parts.push(
            <InlineEditor
              key={`edit-${i}`}
              initial={editing.current}
              onCommit={(text) => void commitRef.current(text)}
              onCancel={() => setEditing(null)}
            />,
            " ",
          );
          skipTo = editing.to;
          continue;
        }
        const e = editAt.get(i);
        if (e) {
          let hit = false;
          for (let j = e.from; j <= e.to && !hit; j++) hit = hits.has(j);
          parts.push(<EditMark key={`e-${e.id}`} edit={e} clean={view === "clean"} hit={hit} />, " ");
          skipTo = e.to;
          continue;
        }
        const w = words[i]!;
        parts.push(
          <span
            key={i}
            data-i={i}
            className={cn(FILLER.test(w.text) && "filler", hits.has(i) && "hit", rangeStart !== undefined && rangeEnd !== undefined && w.end > rangeStart && w.start < rangeEnd && "sel")}
          >
            {w.text}{" "}
          </span>,
        );
      }
      if (parts.length) {
        const t0 = words[b.from]!.start;
        out.push(
          <p key={b.from} data-p={b.from}>
            <button type="button" className="fc-tc-time" data-testid="para-time" title="Jump to the start of this paragraph" onClick={() => onSeekRef.current(t0)}>
              {formatTime(t0, false)}
            </button>
            {showFrames && frameSource && (
              <span className="fc-tc-frame" data-testid="para-frame">
                {frames[t0] && <img src={frames[t0]} alt="" onClick={() => onSeekRef.current(t0)} />}
              </span>
            )}
            {parts}
          </p>,
        );
      }
    }
    return out;
  }, [blocks, words, rangeStart, rangeEnd, editAt, view, editing, showFrames, frameSource, frames, hits, onlyMatches]);

  const onSeekRef = useRef(onSeek);
  useEffect(() => {
    onSeekRef.current = onSeek;
  });

  // The paragraph being spoken, and the outline section it falls in, are marked so you can see where you are.
  const nowPara = current >= 0 ? (blocks.findLast((b) => b.from <= current)?.from ?? -1) : -1;
  const nowSection = current >= 0 ? (outline.findLast((o) => o.word <= current)?.word ?? -1) : -1;
  useEffect(() => {
    const el = nowPara >= 0 ? rootRef.current?.querySelector(`[data-p="${nowPara}"]`) : null;
    el?.classList.add("now");
    return () => el?.classList.remove("now");
  }, [nowPara, body]);

  /** Glides the panel so `el` sits in its vertical middle. Unless forced, nothing moves while it is still on the middle line. */
  const centre = (el: Element | null | undefined, force = false) => {
    const box = scrollerRef.current;
    if (!el || !box) return;
    const outer = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const delta = r.top + r.height / 2 - (outer.top + outer.height / 2);
    if (!force && Math.abs(delta) < Math.max(r.height, 20) * 0.75) return;
    const from = box.scrollTop;
    const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, from + delta));
    cancelAnimationFrame(glide.current);
    if (Math.abs(to - from) < 1) return;
    if (Math.abs(to - from) > box.clientHeight * 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      box.scrollTop = to;
      return;
    }
    const t0 = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / GLIDE_MS);
      box.scrollTop = from + (to - from) * (1 - (1 - k) ** 3);
      if (k < 1) glide.current = requestAnimationFrame(tick);
    };
    glide.current = requestAnimationFrame(tick);
  };

  /** The element showing word i: the word itself, or the wording change that covers it. */
  const elementFor = (i: number) => {
    const root = rootRef.current;
    if (!root) return null;
    const own = root.querySelector(`[data-i="${i}"]`);
    if (own) return own;
    const e = edits.find((x) => x.from <= i && i <= x.to);
    return e ? root.querySelector(`[data-from="${e.from}"]`) : null;
  };

  const goTo = (section: { word: number; time: number }) => {
    onSeek(section.time);
    setFollowing(true);
    centre(rootRef.current?.querySelector(`[data-p="${section.word}"]`), true);
  };

  // Scrolling by hand (wheel, touch, the scrollbar, page keys) stops following.
  useEffect(() => {
    const root = rootRef.current;
    const box = root ? scrollParent(root) : null;
    scrollerRef.current = box;
    if (!box) return;
    const stop = () => {
      cancelAnimationFrame(glide.current);
      setFollowing(false);
    };
    const onPointer = (e: PointerEvent) => {
      if (e.target === box) stop();
    };
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "Home", "End"].includes(e.key)) stop();
    };
    box.addEventListener("wheel", stop, { passive: true });
    box.addEventListener("touchmove", stop, { passive: true });
    box.addEventListener("pointerdown", onPointer);
    box.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(glide.current);
      box.removeEventListener("wheel", stop);
      box.removeEventListener("touchmove", stop);
      box.removeEventListener("pointerdown", onPointer);
      box.removeEventListener("keydown", onKey);
    };
  }, []);

  // Pressing play follows again.
  const wasPlaying = useRef(playing);
  useEffect(() => {
    if (playing && !wasPlaying.current && !searchingRef.current) setFollowing(true);
    wasPlaying.current = playing;
  }, [playing]);

  useEffect(() => {
    const el = speaking >= 0 ? rootRef.current?.querySelector(`[data-i="${speaking}"]`) : null;
    el?.classList.add("on");
    return () => el?.classList.remove("on");
  }, [speaking, body]);

  useEffect(() => {
    if (!playing || !following || editing || current < 0) return;
    centre(elementFor(current));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- centre and elementFor read refs and the current edits
  }, [current, playing, following, editing, body]);

  // The current match is outlined, on every word (or wording change) it covers.
  const match = matches[Math.min(cur, matches.length - 1)];
  useEffect(() => {
    if (!match) return;
    const els = new Set<Element>();
    for (let i = match.from; i <= match.to; i++) {
      const el = elementFor(i);
      if (el) els.add(el);
    }
    els.forEach((el) => el.classList.add("cur"));
    return () => els.forEach((el) => el.classList.remove("cur"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- elementFor reads refs and the current edits
  }, [match, body]);

  /** Makes match k the current one and brings it to the middle of the panel. */
  const jump = (k: number) => {
    if (!matches.length) return;
    const n = ((k % matches.length) + matches.length) % matches.length;
    setCur(n);
    setFollowing(false);
    requestAnimationFrame(() => centre(elementFor(matches[n]!.from), true));
  };

  const search = (q: string) => {
    setQuery(q);
    if (!q.trim()) return;
    setFollowing(false);
    // Start from the first match at or after the words being said, so a search near the playhead lands near it.
    const found = searchTranscript(words, q);
    const k = Math.max(0, found.findIndex((m) => m.to >= current));
    setCur(k);
    if (found[k]) requestAnimationFrame(() => centre(elementFor(found[k]!.from), true));
  };

  const clearSearch = () => {
    setQuery("");
    setOnlyMatches(false);
    setCur(0);
    setFollowing(true);
    if (current >= 0) requestAnimationFrame(() => centre(elementFor(current), true));
  };

  /** The words from..to as they read now, with any wording changes inside applied. */
  const textNow = (from: number, to: number) => {
    const out: string[] = [];
    for (let i = from; i <= to; i++) {
      const e = editAt.get(i);
      if (e) {
        if (e.replacement) out.push(e.replacement);
        i = e.to;
      } else out.push(words[i]!.text);
    }
    return out.join(" ");
  };

  /** Opens the box on words from..to, widened to whole wording changes it touches. */
  const startEditing = (from: number, to: number) => {
    let a = from;
    let b = to;
    for (const e of edits) {
      if (e.to >= a && e.from <= b) {
        a = Math.min(a, e.from);
        b = Math.max(b, e.to);
      }
    }
    const touched = edits.filter((e) => e.to >= a && e.from <= b);
    if (touched.some((e) => !e.editable)) return false;
    setEditing({
      from: a,
      to: b,
      original: words
        .slice(a, b + 1)
        .map((w) => w.text)
        .join(" "),
      current: textNow(a, b),
      replaces: touched.map((e) => e.id),
    });
    return true;
  };

  const commit = async (text: string) => {
    if (!editing || !onWordEdit || saving) return;
    const replacement = text.replace(/\s+/g, " ").trim();
    if (replacement === editing.current.trim()) {
      setEditing(null);
      return;
    }
    setSaving(true);
    try {
      const start = words[editing.from]!.start;
      const ok = await onWordEdit({
        start,
        end: Math.max(words[editing.to]!.end, start + 0.1),
        original: editing.original,
        replacement,
        replaces: editing.replaces,
      });
      if (ok) setEditing(null);
    } finally {
      setSaving(false);
    }
  };
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });

  /** A word index, or the first/last word of a wording change, for a node inside the text. */
  const indexOf = (node: Node | null, end: boolean) => {
    const el = node instanceof Element ? node : node?.parentElement;
    const hit = el?.closest<HTMLElement>("[data-i], [data-from]");
    if (!hit) return undefined;
    if (hit.dataset.i !== undefined) return Number(hit.dataset.i);
    return Number(end ? hit.dataset.to : hit.dataset.from);
  };

  const onMouseUp = (e: MouseEvent) => {
    if ((e.target as Element).closest?.(".fc-tc-input, .fc-tc-bar")) return;
    const sel = window.getSelection();
    const a = sel && !sel.isCollapsed ? indexOf(sel.anchorNode, false) : undefined;
    const b = sel && !sel.isCollapsed ? indexOf(sel.focusNode, false) : undefined;
    if (a !== undefined && b !== undefined && canComment) {
      const from = Math.min(a, b);
      const to = Math.max(indexOf(sel!.anchorNode, true)!, indexOf(sel!.focusNode, true)!);
      sel!.removeAllRanges();
      onRange(words[from]!.start, Math.max(words[to]!.end, words[from]!.start + 0.1));
      if (canEdit) startEditing(from, to);
      return;
    }
    const mark = (e.target as Element).closest?.<HTMLElement>("[data-from]");
    if (mark && (!sel || sel.isCollapsed)) {
      const from = Number(mark.dataset.from);
      if (!searching) setFollowing(true);
      onSeek(words[from]!.start);
      if (canEdit && mark.dataset.editable) startEditing(from, Number(mark.dataset.to));
      return;
    }
    const clicked = indexOf(e.target as Node, false);
    if (clicked !== undefined && (!sel || sel.isCollapsed)) {
      if (!searching) setFollowing(true);
      onSeek(words[clicked]!.start);
    }
  };

  if (!words.length) {
    return (
      <div className="fc-transcript">
        <p className="fc-caption hint">No speech in this version.</p>
      </div>
    );
  }

  const hint = editing
    ? "Type the new words. Enter saves, Esc cancels. Put the words back as they were to undo the change."
    : canComment
      ? canEdit
        ? "Click a word to jump there. Select words and type over them to change them."
        : "Click a word to jump there. Select words to comment on them."
      : "Click a word to jump there.";

  return (
    <div ref={rootRef} className="fc-transcript" onMouseUp={onMouseUp}>
      <div className="fc-tc-bar">
        <div className="fc-tc-search" role="search">
          <label className="fc-tc-find">
            <Search size={14} aria-hidden />
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder="Search the transcript"
              aria-label="Search the transcript"
              data-testid="transcript-search"
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  jump(cur + (e.shiftKey ? -1 : 1));
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) clearSearch();
                  else searchRef.current?.blur();
                }
              }}
            />
            {query && (
              <button type="button" className="fc-tc-clear" title="Clear the search (Esc)" aria-label="Clear the search" data-testid="search-clear" onClick={() => {
                clearSearch();
                searchRef.current?.focus();
              }}>
                <X size={14} />
              </button>
            )}
          </label>
          {searching && (
            <>
              <span className="fc-tc-nav">
              <span className="fc-tc-count" aria-live="polite" data-testid="search-count">
                {matches.length ? `${Math.min(cur, matches.length - 1) + 1} of ${matches.length}` : "No matches"}
              </span>
              <button type="button" className="fc-tc-step" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={!matches.length} onClick={() => jump(cur - 1)} data-testid="search-prev">
                <ChevronUp size={16} />
              </button>
              <button type="button" className="fc-tc-step" title="Next match (Enter)" aria-label="Next match" disabled={!matches.length} onClick={() => jump(cur + 1)} data-testid="search-next">
                <ChevronDown size={16} />
              </button>
              </span>
              <div className="fc-seg" role="group" aria-label="Which paragraphs to show">
                <button type="button" aria-pressed={onlyMatches} disabled={!matches.length} onClick={() => setOnlyMatches(!onlyMatches)} data-testid="search-only">
                  Only matches
                </button>
              </div>
            </>
          )}
        </div>
        <p className="fc-caption hint">{hint}</p>
        {editing && onCommentInstead && (
          <button
            type="button"
            className="fc-btn ghost sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setEditing(null);
              onCommentInstead();
            }}
          >
            Comment instead
          </button>
        )}
        {!following && current >= 0 && (
          <button
            type="button"
            className="fc-btn outline sm fc-tc-follow"
            title="Keep the words being said in the middle of the panel"
            data-testid="follow-toggle"
            onClick={() => {
              setFollowing(true);
              centre(elementFor(current), true);
            }}
          >
            Follow video
          </button>
        )}
        <div className="fc-seg" role="group" aria-label="Navigate the script">
          <button type="button" aria-pressed={showOutline} onClick={() => setShowOutline(!showOutline)} data-testid="outline-toggle">
            Outline
          </button>
          {frameSource && (
            <button type="button" aria-pressed={showFrames} onClick={() => setShowFrames(!showFrames)} data-testid="frames-toggle">
              Frames
            </button>
          )}
        </div>
        {edits.length > 0 && !editing && (
          <div className="fc-seg" role="group" aria-label="Show the script">
            <button type="button" aria-pressed={view === "changes"} onClick={() => chooseView("changes")}>
              Changes ({edits.length})
            </button>
            <button type="button" aria-pressed={view === "clean"} onClick={() => chooseView("clean")}>
              Clean
            </button>
          </div>
        )}
      </div>
      {showOutline && (
        <nav className="fc-tc-outline" aria-label="Outline" data-testid="outline">
          {outline.map((o) => (
            <button key={o.word} type="button" className={cn(o.word === nowSection && "now")} onClick={() => goTo(o)} data-testid="outline-item">
              <span className="t">{formatTime(o.time, false)}</span>
              <span className="fc-truncate">{o.label}</span>
            </button>
          ))}
        </nav>
      )}
      {body}
    </div>
  );
}

/** One wording change in the text: struck-out and new words, or just the new words in the clean view. */
function EditMark({ edit, clean, hit }: { edit: PlacedEdit; clean: boolean; hit?: boolean }) {
  const title = edit.editable ? `Was: “${edit.original}”. Click to change it again.` : `Was: “${edit.original}”`;
  return (
    <span
      className={cn("fc-tc", clean && "clean", edit.editable && "editable", hit && "hit")}
      data-from={edit.from}
      data-to={edit.to}
      data-editable={edit.editable ? "1" : undefined}
      data-testid="tracked-change"
      title={title}
    >
      {clean
        ? edit.replacement || ""
        : diffWords(edit.original, edit.replacement).map((part, i) => {
            if (part.op === "del") return <del key={i}>{part.text}</del>;
            if (part.op === "ins") return <ins key={i}>{part.text}</ins>;
            return <span key={i}>{part.text}</span>;
          }).flatMap((node, i) => (i ? [" ", node] : [node]))}
    </span>
  );
}

/** The selected words, typed over in place. Starts with them all selected, so typing replaces them. */
function InlineEditor({ initial, onCommit, onCancel }: { initial: string; onCommit(text: string): void; onCancel(): void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = initial;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  }, [initial]);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onCommit(ref.current?.textContent ?? "");
    else onCancel();
  };
  return (
    <span
      ref={ref}
      className="fc-tc-input"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label="New words"
      data-testid="word-edit"
      spellCheck
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}

const started = new Set<string>();

/**
 * Local transcription for a video version without a transcript: starts on its own when whisper.cpp and a model are
 * installed, and reports progress. Null when the version has a transcript, is a storyboard, or the source can't.
 */
export function useTranscription(data: ReviewDataSource, reviewId: string, version: ReviewVersion | undefined) {
  const n = version && !version.transcript && !version.panels?.length && data.transcription ? version.number : undefined;
  const key = n === undefined ? null : `${reviewId}:${n}`;
  const [status, setStatus] = useState<{ key: string; status: TranscriptionStatus } | null>(null);
  // Bumped by the buttons: `start` asks the server to transcribe, otherwise it just looks again.
  const [request, setRequest] = useState({ seq: 0, start: false });

  useEffect(() => {
    if (!key || n === undefined) return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async (start: boolean) => {
      try {
        let s = start ? await data.transcribe!(reviewId, n) : await data.transcription!(reviewId, n);
        // Transcribing is free and stays on this computer, so it starts by itself when everything is installed.
        if (s.state === "ready" && !started.has(key)) {
          started.add(key);
          s = await data.transcribe!(reviewId, n);
        }
        if (cancelled) return;
        setStatus({ key, status: s });
        if (s.state === "queued" || s.state === "running") timer = window.setTimeout(() => void poll(false), 1000);
      } catch {
        /* the server went away; the review page shows that */
      }
    };
    void poll(request.start);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [data, reviewId, n, key, request]);

  if (!key) return null;
  return {
    status: status?.key === key ? status.status : null,
    /** Starts transcribing (downloading the model first if needed), or retries after a failure. */
    start: () => setRequest((r) => ({ seq: r.seq + 1, start: true })),
    /** Looks again, e.g. after installing whisper.cpp. */
    recheck: () => setRequest((r) => ({ seq: r.seq + 1, start: false })),
  };
}

const pct = (p: number | undefined) => (p === undefined ? "" : ` ${Math.round(p * 100)}%`);

/** What the Transcript tab shows while there's no transcript yet. */
export function TranscriptionState({ transcription }: { transcription: NonNullable<ReturnType<typeof useTranscription>> }) {
  const { status, start, recheck } = transcription;
  if (!status) return <div className="fc-transcript" />;
  const mac = /Mac/.test(navigator.platform);
  let body: ReactNode;
  switch (status.state) {
    case "ready":
    case "queued":
    case "running": {
      const downloading = status.state !== "ready" && status.downloading !== undefined;
      const progress = status.state === "ready" ? undefined : downloading ? status.downloading : status.progress;
      body = (
        <>
          <p>{downloading ? `Downloading the speech model…${pct(progress)}` : `Transcribing on this computer…${pct(progress)}`}</p>
          <div className="fc-progress">
            <span style={{ width: `${(progress ?? 0) * 100}%` }} />
          </div>
        </>
      );
      break;
    }
    case "no-model":
      body = (
        <>
          <p>Transcribe this video to see what's said and comment on words.</p>
          <p className="hint">
            The first time, Framalade downloads a speech model ({status.modelSize}) from Hugging Face. Your video stays on this computer.
          </p>
          <button type="button" className="fc-btn sm" onClick={start}>
            Transcribe
          </button>
        </>
      );
      break;
    case "no-tool":
      body = (
        <>
          <p>To see what's said, install {status.ffmpeg ? "whisper.cpp" : "ffmpeg and whisper.cpp"}. Framalade then transcribes each version on this computer.</p>
          {mac ? (
            <code>brew install {status.ffmpeg ? "" : "ffmpeg "}whisper-cpp</code>
          ) : (
            <a href="https://github.com/ggml-org/whisper.cpp#quick-start" target="_blank" rel="noreferrer">
              How to install whisper.cpp
            </a>
          )}
          <p className="hint">Or ask your agent to attach a transcript.</p>
          <button type="button" className="fc-btn ghost sm" onClick={recheck}>
            Check again
          </button>
        </>
      );
      break;
    case "failed":
      body = (
        <>
          <p>Couldn't transcribe this version{status.error ? `: ${status.error}` : "."}</p>
          <button type="button" className="fc-btn sm" onClick={start}>
            Try again
          </button>
        </>
      );
      break;
    default:
      body = null;
  }
  return <div className="fc-transcript fc-transcribe">{body}</div>;
}
