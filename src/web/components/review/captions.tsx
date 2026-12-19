import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import type { ReviewComment, Transcript, TranscriptWord } from "@/lib/api";
import { captionLines } from "../../../core/transcript";
import { cn } from "@/lib/utils";
import { placeEdits, wordIndexAt, type PlacedEdit, type WordEditChange } from "./transcript";

/** A line stays up this long after its last word, so short pauses don't blank the band. */
const LINGER = 1.2;

/** One word of a caption line as it reads now: a spoken word, or a word of a wording change that covers words from..to. */
export interface CaptionToken {
  text: string;
  from: number;
  to: number;
  edit?: PlacedEdit;
}

/** The words from..to-1 as they read now, with wording changes applied. A change that is a cut leaves no words. */
export function captionTokens(words: TranscriptWord[], edits: PlacedEdit[], from: number, to: number): CaptionToken[] {
  const out: CaptionToken[] = [];
  for (let i = from; i < to; i++) {
    const e = edits.find((x) => x.from <= i && i <= x.to);
    if (e) {
      for (const text of e.replacement.split(/\s+/).filter(Boolean)) out.push({ text, from: e.from, to: e.to, edit: e });
      i = e.to;
      continue;
    }
    out.push({ text: words[i]!.text, from: i, to: i });
  }
  return out;
}

/**
 * The wording change that turns a caption line into `text`: only the words that differ, widened to whole earlier
 * changes they touch (which it replaces). Null when nothing changed; "locked" when it would replace a sent change.
 */
export function captionLineChange(words: TranscriptWord[], tokens: CaptionToken[], text: string, edits: PlacedEdit[]): WordEditChange | "locked" | null {
  const next = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const cur = tokens.map((t) => t.text);
  let p = 0;
  while (p < cur.length && p < next.length && cur[p] === next[p]) p++;
  let s = 0;
  while (s < cur.length - p && s < next.length - p && cur[cur.length - 1 - s] === next[next.length - 1 - s]) s++;
  let a = p;
  let b = cur.length - s;
  let na = p;
  let nb = next.length - s;
  if (a === b && na === nb) return null;
  if (a === b) {
    // Words added between two others: the change needs at least one word as spoken to sit on.
    if (a > 0) {
      a--;
      na--;
    } else if (b < cur.length) {
      b++;
      nb++;
    } else return null;
  }
  const changed = tokens.slice(a, b);
  const from = Math.min(...changed.map((t) => t.from));
  const to = Math.max(...changed.map((t) => t.to));
  let A = a;
  while (A > 0 && tokens[A - 1]!.from >= from) A--;
  let B = b;
  while (B < tokens.length && tokens[B]!.to <= to) B++;
  const replacement = [...cur.slice(A, a), ...next.slice(na, nb), ...cur.slice(b, B)].join(" ");
  const touched = edits.filter((e) => e.from >= from && e.to <= to);
  if (touched.some((e) => !e.editable)) return "locked";
  const start = words[from]!.start;
  return {
    start,
    end: Math.max(words[to]!.end, start + 0.1),
    original: words
      .slice(from, to + 1)
      .map((w) => w.text)
      .join(" "),
    replacement,
    replaces: touched.map((e) => e.id),
  };
}

interface BandProps {
  transcript: Transcript;
  time: number;
  /** The version's comments, so wording changes show in the captions too. */
  comments?: ReviewComment[];
  /** Clicking the band pauses the video. */
  onPause?(): void;
  /** Saves a wording change; with it (and an open version) clicking the band edits the line in place. */
  onWordEdit?(change: WordEditChange): Promise<boolean>;
  canEdit?: boolean;
  /** Hides the band (the captions button in the controls brings it back). */
  onHide?(): void;
  /** Words new since the version compared in the Changes tab (word indexes), underlined. */
  newWords?: Set<number>;
}

/**
 * The line being said, under the video (never over it), with the spoken word marked as it is said. A transcript that
 * only timed whole lines marks the line instead. Click it to pause and type over a word or two: Enter or clicking away
 * saves the change as a wording change, Esc cancels.
 */
export function CaptionBand({ transcript, time, comments = [], onPause, onWordEdit, canEdit = false, onHide, newWords }: BandProps) {
  const { words } = transcript;
  const lines = useMemo(() => captionLines(transcript), [transcript]);
  const editable = canEdit && Boolean(onWordEdit);
  const edits = useMemo(() => placeEdits(words, comments, editable), [words, comments, editable]);
  const [editing, setEditing] = useState<{ tokens: CaptionToken[]; x: number; y: number } | null>(null);
  const current = wordIndexAt(words, time);
  let line = -1;
  if (current >= 0) {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid]! <= current) {
        line = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
  }
  const from = line >= 0 ? lines[line]! : -1;
  const to = line >= 0 ? (lines[line + 1] ?? words.length) : -1;
  const shown = line >= 0 && time < words[to - 1]!.end + LINGER;
  const spoken = current >= 0 && time >= words[current]!.start && time < words[current]!.end ? current : -1;
  const tokens = useMemo(() => (shown ? captionTokens(words, edits, from, to) : []), [shown, words, edits, from, to]);

  const onClick = (e: ReactMouseEvent) => {
    if (editing || (e.target as Element).closest?.(".fc-captions-hide")) return;
    onPause?.();
    if (editable && tokens.length) setEditing({ tokens, x: e.clientX, y: e.clientY });
  };

  const save = async (text: string) => {
    if (!editing || !onWordEdit) return setEditing(null);
    const change = captionLineChange(words, editing.tokens, text, edits);
    if (change === "locked") {
      toast.error("That part was already sent to the agent, so it can't be changed here.");
      return setEditing(null);
    }
    if (!change) return setEditing(null);
    if (await onWordEdit(change)) setEditing(null);
  };

  return (
    <div
      className={cn("fc-captions", editable && "editable", editing && "editing")}
      data-testid="captions"
      aria-live="off"
      title={editing ? undefined : editable ? "Click to pause and change the words" : "Click to pause"}
      onClick={onClick}
    >
      {editing ? (
        <BandEditor initial={editing.tokens.map((t) => t.text).join(" ")} at={editing} onDone={(text) => void save(text)} onCancel={() => setEditing(null)} />
      ) : (
        shown && (
          <div className={cn("fc-caption-copy", transcript.lineTimed && time < words[to - 1]!.end && "is-reading")}>
            {tokens.map((t, k) => (
              <span key={`${t.from}-${k}`}>
                {k > 0 && " "}
                <span className={cn(!transcript.lineTimed && spoken >= t.from && spoken <= t.to && "is-reading", t.edit && "changed", !t.edit && newWords?.has(t.from) && "vd-new")}>{t.text}</span>
              </span>
            ))}
          </div>
        )
      )}
      {onHide && !editing && (
        <button
          type="button"
          className="fc-captions-hide"
          aria-label="Hide captions"
          title="Hide captions (the captions button below brings them back)"
          data-testid="captions-hide"
          onClick={onHide}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** The caption line typed over in place, with the caret where the band was clicked. */
function BandEditor({ initial, at, onDone, onCancel }: { initial: string; at: { x: number; y: number }; onDone(text: string): void; onCancel(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = initial;
    el.focus();
    const sel = window.getSelection();
    let range: Range | null = null;
    const doc = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
    if (doc.caretRangeFromPoint) {
      const r = doc.caretRangeFromPoint(at.x, at.y);
      if (r && el.contains(r.startContainer)) range = r;
    }
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    sel?.removeAllRanges();
    sel?.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the editor opens
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onDone(ref.current?.textContent ?? "");
    else onCancel();
  };
  return (
    <div
      ref={ref}
      className="fc-caption-edit"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label="Change the words of this caption"
      data-testid="caption-edit"
      spellCheck
      onKeyDown={(e) => {
        if (e.key === "Enter") {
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

const CAPTIONS_KEY = "framalade.captions";

/** Captions are on unless the viewer turned them off; the choice is kept in this browser, for every project. */
export function useCaptionsOn() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(CAPTIONS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(CAPTIONS_KEY, v ? "1" : "0");
    } catch {
      /* private window */
    }
  };
  return [on, set] as const;
}
