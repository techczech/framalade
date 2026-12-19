import { AudioLines, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, FileDiff, MessageSquare, Minus, Play, Plus, Replace, StickyNote, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuLabel } from "@/components/menu";
import { formatTime, relativeTime, type Review, type ReviewVersion, type TranscriptWord } from "@/lib/api";
import type { ReviewDataSource } from "@/lib/data-source";
import { cn } from "@/lib/utils";
import { compareReviewVersions, defaultSince, type ChangeKind, type PlacedComment, type VersionChange, type VersionComparison } from "../../../core/version-diff";

/** A jump lands this long before the change, so it is heard from its start. */
export const JUMP_LEAD = 1;
/** A card's text is clamped to four lines past this many characters. */
const LONG_CHANGE = 260;

// Transcripts of earlier versions, kept for the session: comparing again (a new "since", a new comment) reuses them.
const words = new Map<string, Promise<TranscriptWord[] | undefined>>();

/**
 * The comparison the Changes tab shows: the watched version against `since` (by default the last version the user
 * reviewed). `null` while loading or when there is nothing to compare.
 */
export function useVersionChanges(data: ReviewDataSource, review: Review, version: ReviewVersion, enabled: boolean) {
  const fallback = defaultSince(review, version.number);
  const [picked, setPicked] = useState<{ to: number; since: number } | null>(null);
  const since = picked?.to === version.number ? picked.since : fallback;
  const [result, setResult] = useState<{ key: string; value: VersionComparison } | null>(null);
  const on = enabled && since !== undefined && !version.panels?.length;
  // Recompared only when what goes in changes: the versions' transcripts and change notes, and the comments on them.
  const key = useMemo(() => {
    if (!on) return null;
    const between = review.versions.filter((v) => v.number >= since && v.number <= version.number);
    const transcripts = between.map((v) => `${v.number}=${v.transcript?.file ?? ""}/${v.transcript?.words ?? 0}/${v.changeNotes?.length ?? 0}`).join(",");
    const comments = review.comments
      .filter((c) => c.version >= since && c.version < version.number)
      .map((c) => `${c.id}/${c.text.length}/${c.time}`)
      .join(",");
    return `${review.id}:${since}:${version.number}:${transcripts}:${comments}`;
  }, [on, review, since, version.number]);
  const reviewRef = useRef(review);
  useEffect(() => {
    reviewRef.current = review;
  });
  useEffect(() => {
    if (!key || since === undefined) return;
    const review = reviewRef.current;
    let cancelled = false;
    const load = (n: number) => {
      const v = review.versions.find((x) => x.number === n);
      const k = `${review.id}:${n}:${v?.transcript?.file}:${v?.transcript?.words}`;
      if (!words.has(k)) words.set(k, data.transcript(review.id, n).then((t) => t.words, () => (words.delete(k), undefined)));
      return words.get(k)!;
    };
    void compareReviewVersions(review, since, version.number, load).then((value) => {
      if (!cancelled) setResult({ key, value });
    });
    return () => {
      cancelled = true;
    };
  }, [key, data, since, version.number]);
  return {
    since,
    fallback,
    setSince: (n: number) => setPicked({ to: version.number, since: n }),
    result: key && result?.key === key ? result.value : null,
  };
}

export type VersionChanges = ReturnType<typeof useVersionChanges>;

const KIND: Record<ChangeKind, [ReactNode, string]> = {
  added: [<Plus key="i" />, "Added"],
  cut: [<Minus key="i" />, "Cut"],
  reworded: [<Replace key="i" />, "Reworded"],
  revoiced: [<AudioLines key="i" />, "Re-voiced"],
  picture: [<StickyNote key="i" />, "Picture only"],
};

export const kindLabel = (k: ChangeKind) => KIND[k][1];

/** "21 s", "4 min 39 s". */
function seconds(s: number) {
  const a = Math.abs(s);
  return a >= 60 ? `${Math.floor(a / 60)} min ${Math.round(a % 60)} s` : `${Math.round(a)} s`;
}

/** The newer words of a change, by kind: what Play before is offered for (there is nothing before an addition). */
export const hasBefore = (c: VersionChange) => c.kind !== "added" && c.kind !== "picture";

function Summary({ result }: { result: VersionComparison }) {
  const n: Partial<Record<ChangeKind, number>> = {};
  for (const c of result.changes) n[c.kind] = (n[c.kind] ?? 0) + 1;
  const bits = [
    n.added && `${n.added} added`,
    n.cut && `${n.cut} cut`,
    n.reworded && `${n.reworded} reworded`,
    n.revoiced && `${n.revoiced} re-voiced`,
    n.picture && `${n.picture} picture only`,
  ].filter(Boolean);
  const total = result.changes.length;
  const length = result.wordsReady && Math.round(result.shift) !== 0 ? `${seconds(result.shift)} ${result.shift > 0 ? "longer" : "shorter"}` : null;
  return (
    <span className="vd-sum" data-testid="changes-summary">
      <b>
        {total} change{total === 1 ? "" : "s"}
      </b>
      {[...bits, length].filter(Boolean).map((b) => ` · ${b}`)}
    </span>
  );
}

function CommentLine({ c }: { c: PlacedComment }) {
  const text = c.text.length > 160 ? `${c.text.slice(0, 160)}…` : c.text;
  return (
    <div className="vd-sub comment">
      <MessageSquare />
      <span>
        <b>
          Your comment on v{c.version}
          {c.wholeVideo ? " (whole video)" : ` at ${formatTime(c.time, false)}`}:
        </b>{" "}
        {text}
      </span>
    </div>
  );
}

function Card({
  c,
  since,
  active,
  onJump,
  onPlayBefore,
}: {
  c: VersionChange;
  since: number;
  active: boolean;
  onJump(): void;
  onPlayBefore(): void;
}) {
  const [open, setOpen] = useState(false);
  const [icon, label] = KIND[c.kind];
  const long = c.parts.reduce((s, p) => s + p.text.length, 0) > LONG_CHANGE;
  const len =
    c.kind === "added" || c.kind === "reworded" ? seconds(c.end - c.time) : c.kind === "cut" && c.oldEnd !== undefined ? `${seconds(c.oldEnd - c.oldTime!)} cut` : null;
  return (
    <li className={cn("vd-card", active && "is-active")} data-testid="change-card" onClick={onJump}>
      <div className="top">
        <button
          type="button"
          className="fc-tc-time"
          onClick={(e) => {
            e.stopPropagation();
            onJump();
          }}
        >
          {formatTime(c.time, false)}
        </button>
        <span className="vd-kind">
          {icon}
          {label}
        </span>
        {len && <span className="len">{len}</span>}
        {c.kind !== "picture" && c.oldTime !== undefined && (
          <span className="was">
            was {formatTime(c.oldTime, false)} in v{since}
          </span>
        )}
      </div>
      {c.parts.length > 0 && (
        <>
          <p className={cn("body", long && !open && "clamp")}>
            {c.before && <span className="ctx">…{c.before} </span>}
            {c.parts.map((p, i) => (
              <span key={i}>
                {i > 0 && " "}
                {p.op === "ins" ? <ins>{p.text}</ins> : p.op === "del" ? <del>{p.text}</del> : p.op === "voice" ? <span className="voice">{p.text}</span> : p.text}
              </span>
            ))}
            {c.after && <span className="ctx"> {c.after}…</span>}
          </p>
          {long && (
            <button
              type="button"
              className="more"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(!open);
              }}
            >
              {open ? "Show less" : "Show all"}
            </button>
          )}
        </>
      )}
      {c.notes.map((n, i) => (
        <div key={`n${i}`} className="vd-sub note">
          <StickyNote />
          <span>
            <b>Note from the agent, v{n.version}:</b> {n.text}
          </span>
        </div>
      ))}
      {c.comments.map((x) => (
        <CommentLine key={x.id} c={x} />
      ))}
      {hasBefore(c) && (
        <div className="vd-acts">
          <button
            type="button"
            className="fc-btn ghost sm"
            onClick={(e) => {
              e.stopPropagation();
              onPlayBefore();
            }}
            data-testid="play-before"
          >
            <Play className="fc-i xs" /> Play before (v{since})
          </button>
        </div>
      )}
    </li>
  );
}

/** ↑ ↓ with "n of N": the same control as the transcript search's steps. */
function Steps({ cur, count, onStep }: { cur: number; count: number; onStep(dir: 1 | -1): void }) {
  return (
    <span className="fc-tc-nav">
      <span className="fc-tc-count" aria-live="polite">
        {cur >= 0 ? cur + 1 : "–"} of {count}
      </span>
      <button type="button" className="fc-tc-step" title="Previous change ([)" aria-label="Previous change" disabled={!count} onClick={() => onStep(-1)}>
        <ChevronUp className="fc-i sm" />
      </button>
      <button type="button" className="fc-tc-step" title="Next change (])" aria-label="Next change" disabled={!count} onClick={() => onStep(1)} data-testid="changes-next">
        <ChevronDown className="fc-i sm" />
      </button>
    </span>
  );
}

/** The Changes tab: what changed since an earlier version, one card per change, each one a jump. */
export function ChangesPanel({
  review,
  version,
  changes,
  onSince,
  cur,
  onJump,
  onStep,
  onPlayBefore,
  onSeek,
}: {
  review: Review;
  version: ReviewVersion;
  changes: VersionChanges;
  onSince(n: number): void;
  cur: number;
  onJump(i: number): void;
  onStep(dir: 1 | -1): void;
  onPlayBefore(i: number): void;
  onSeek(t: number): void;
}) {
  const { since, fallback, result } = changes;
  const listRef = useRef<HTMLDivElement>(null);
  // The current change stays in view when it is reached from the player bar or the keys.
  useEffect(() => {
    if (cur < 0) return;
    listRef.current?.querySelectorAll<HTMLElement>("[data-testid=change-card]")[cur]?.scrollIntoView({ block: "nearest" });
  }, [cur]);
  const earlier = useMemo(() => review.versions.filter((v) => v.number < version.number).reverse(), [review, version]);

  if (since === undefined) {
    return (
      <div className="vd-empty" data-testid="changes-empty">
        <h3>Nothing to compare yet</h3>
        <p>This is the first version. When your agent adds the next one, this tab shows what changed and lets you jump to each change.</p>
      </div>
    );
  }
  const between = review.versions.filter((v) => v.number > since && v.number <= version.number && v.note);
  return (
    <div className="vd-pane" ref={listRef} data-testid="changes-panel">
      <div className="vd-head">
        <div className="vd-row">
          <span className="lab">Changes since</span>
          <Menu
            align="start"
            label="Show changes since"
            trigger={
              <button type="button" className="fc-btn sm" data-testid="changes-since">
                v{since} <ChevronDown className="fc-i xs" />
              </button>
            }
          >
            <MenuLabel>Show changes since</MenuLabel>
            {earlier.map((v) => (
              <MenuItem key={v.number} checked={v.number === since} hint={v.number === fallback ? "last you reviewed" : relativeTime(v.createdAt)} onSelect={() => onSince(v.number)}>
                <span className="fc-truncate">
                  v{v.number}
                  {v.note ? ` · ${v.note}` : ""}
                </span>
              </MenuItem>
            ))}
          </Menu>
          <span className="to">→ v{version.number}, this version</span>
        </div>
        {result && (
          <div className="vd-row">
            <Summary result={result} />
            <span className="fc-grow" />
            <Steps cur={cur} count={result.changes.length} onStep={onStep} />
          </div>
        )}
      </div>
      {!result ? (
        <p className="fc-caption vd-empty">Comparing…</p>
      ) : (
        <>
          {result.tooDifferent && (
            <div className="vd-empty">
              <p>
                v{since} and v{version.number} are too different to compare word by word. Pick a later version under Changes since.
                {result.changes.length ? " The agent's notes:" : ""}
              </p>
            </div>
          )}
          {!result.wordsReady && !result.tooDifferent && (
            <div className="vd-empty">
              <p style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <Clock className="fc-i xs" style={{ marginTop: 3, flex: "none" }} />
                <span>
                  {review.versions.find((v) => v.number === version.number)?.transcript
                    ? `The transcript for v${since} isn't ready, so changes in the words can't be shown.`
                    : `The transcript for v${version.number} isn't ready yet. Changes in the words show up here when it is.`}{" "}
                  {result.changes.length ? "Until then, the agent's notes:" : ""}
                </span>
              </p>
            </div>
          )}
          {between.length > 0 && (
            <details className="vd-vnotes">
              <summary>What the agent said with {between.map((v) => `v${v.number}`).join(", ")}</summary>
              {between.map((v) => (
                <p key={v.number}>
                  <span className="v">v{v.number}</span>
                  {v.note}
                </p>
              ))}
            </details>
          )}
          {result.changes.length ? (
            <ol className="vd-list">
              {result.changes.map((c, i) => (
                <Card key={`${c.kind}-${c.time}-${i}`} c={c} since={since} active={i === cur} onJump={() => onJump(i)} onPlayBefore={() => onPlayBefore(i)} />
              ))}
            </ol>
          ) : (
            result.wordsReady && (
              <div className="vd-empty">
                <p>The words are the same as in v{since}, and the agent left no notes about the picture.</p>
              </div>
            )
          )}
          {result.loose.length > 0 && (
            <>
              <p className="vd-h">Your comments with no change in the words</p>
              <ol className="vd-list">
                {result.loose.map((c) => (
                  <li key={c.id} className="vd-card" onClick={() => c.mapped !== undefined && onSeek(c.mapped)}>
                    <div className="top">
                      {c.mapped !== undefined ? (
                        <button type="button" className="fc-tc-time">
                          {formatTime(c.mapped, false)}
                        </button>
                      ) : (
                        <span className="len">Whole video</span>
                      )}
                      <span className="was">{c.wholeVideo ? `on v${c.version}` : `was ${formatTime(c.time, false)} in v${c.version}`}</span>
                    </div>
                    <p className="body">{c.text}</p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** ‹ Change n/N since vX › in the player bar; the label opens the Changes tab. */
export function ChangeJump({ cur, count, since, onStep, onOpen }: { cur: number; count: number; since: number; onStep(dir: 1 | -1): void; onOpen(): void }) {
  return (
    <span className="vd-jump" role="group" aria-label={`Changes since v${since}`} data-testid="change-jump">
      <button type="button" className="fc-btn ghost icon sm round" title="Previous change ([)" aria-label="Previous change" onClick={() => onStep(-1)}>
        <ChevronLeft className="fc-i sm" />
      </button>
      <button type="button" className="lbl" title="Show the list of changes" onClick={onOpen}>
        <FileDiff className="fc-i xs" />
        Change{" "}
        <span className="n">
          {cur >= 0 ? cur + 1 : "–"}/{count}
        </span>{" "}
        since v{since}
      </button>
      <button type="button" className="fc-btn ghost icon sm round" title="Next change (])" aria-label="Next change" onClick={() => onStep(1)} data-testid="change-jump-next">
        <ChevronRight className="fc-i sm" />
      </button>
    </span>
  );
}

/** "Playing v5, before the change · Back to v6", over the video while Play before is on. */
export function BeforeChip({ from, to, onBack }: { from: number; to: number; onBack(): void }) {
  return (
    <span className="vd-before" data-testid="before-chip">
      <Undo2 className="fc-i xs" />
      Playing v{from}, before the change
      <button type="button" onClick={onBack}>
        Back to v{to}
      </button>
    </span>
  );
}

/** Where each change sits on the timeline: bands for words, ticks for cuts, rings for picture-only notes. */
export interface LaneMark {
  kind: ChangeKind;
  time: number;
  end: number;
}
