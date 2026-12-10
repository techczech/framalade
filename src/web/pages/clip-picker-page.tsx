import { Check, Loader2, Pause, Play, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { BackHeader } from "@/components/header";
import { NotHere } from "@/components/states";
import { api, formatTime } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ClipPick, ClipSessionView } from "../../core/clip-picks";

type Session = ClipSessionView;
type Decision = "build" | "skip" | undefined;

/** The source video, played only between a clip's start and end. */
function ClipPlayer({ src, start, end }: { src: string; start: number; end: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (playing) return v.pause();
    if (v.currentTime < start || v.currentTime >= end - 0.05) v.currentTime = start;
    void v.play().catch(() => {});
  };
  return (
    <div className="fc-clip-video">
      <video
        ref={ref}
        src={`${src}#t=${start}`}
        preload="metadata"
        playsInline
        data-testid="clip-video"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.currentTime >= end) {
            v.pause();
            v.currentTime = start;
          }
        }}
      />
      <button type="button" className="fc-btn sm" onClick={toggle} data-testid="clip-play">
        {playing ? <Pause className="fc-i xs fill" /> : <Play className="fc-i xs fill" />} {playing ? "Pause" : "Play this clip"}
      </button>
    </div>
  );
}

function ClipRow({ clip, src, decision, title, onDecision, onTitle }: { clip: ClipPick; src: string; decision: Decision; title: string; onDecision(d: Decision): void; onTitle(t: string): void }) {
  const titles = [...new Set([clip.hook_title, ...clip.alt_titles])];
  return (
    <section className={cn("fc-clip", decision === "build" && "is-build", decision === "skip" && "is-skip")} data-testid={`clip-${clip.id}`}>
      <ClipPlayer src={src} start={clip.start_s} end={clip.end_s} />
      <div className="fc-clip-body">
        <div className="fc-clip-head">
          <span className="fc-readout">
            {formatTime(clip.start_s)} – {formatTime(clip.end_s)} <span>({Math.round(clip.end_s - clip.start_s)} s)</span>
          </span>
          {clip.rank > 0 && <span className="fc-caption">Rank {clip.rank}</span>}
          <span className="fc-grow" />
          <div className="fc-clip-choice" role="group" aria-label={`Clip ${clip.id}`}>
            <button type="button" className={cn("fc-btn sm", decision === "build" ? "primary" : "outline")} aria-pressed={decision === "build"} onClick={() => onDecision("build")} data-testid={`build-${clip.id}`}>
              <Check className="fc-i xs" /> Build
            </button>
            <button type="button" className={cn("fc-btn sm", decision === "skip" ? "primary" : "outline")} aria-pressed={decision === "skip"} onClick={() => onDecision("skip")} data-testid={`skip-${clip.id}`}>
              Skip
            </button>
          </div>
        </div>
        <p className="fc-clip-text">{clip.spoken_text}</p>
        <div className="fc-clip-titles">
          <div className="fc-caption">Hook title</div>
          <div className="fc-row" style={{ flexWrap: "wrap", gap: 6 }}>
            {titles.map((t) => (
              <button key={t} type="button" className={cn("fc-btn sm", title === t ? "primary" : "outline")} aria-pressed={title === t} onClick={() => onTitle(t)}>
                {t}
              </button>
            ))}
          </div>
          <input className="fc-clip-input" value={title} onChange={(e) => onTitle(e.target.value)} aria-label={`Title for clip ${clip.id}`} data-testid={`title-${clip.id}`} />
        </div>
        {clip.context_gaps.length > 0 && (
          <div className="fc-clip-gaps" data-testid={`gaps-${clip.id}`}>
            <div className="fc-caption">Context gaps</div>
            <ul>
              {clip.context_gaps.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </div>
        )}
        {(clip.stands_alone_because || clip.vertical_notes || clip.scenes?.length) && (
          <details className="fc-clip-more">
            <summary>Why it stands alone, scenes, notes for 9:16</summary>
            {clip.stands_alone_because && <p>{clip.stands_alone_because}</p>}
            {clip.scenes?.length ? <p>Scenes: {clip.scenes.join(", ")}</p> : null}
            {clip.vertical_notes && <p>{clip.vertical_notes}</p>}
          </details>
        )}
      </div>
    </section>
  );
}

/** One page for a clip-picks.json: play each clip, choose its title, mark Build or Skip, then Send picks to the agent. */
export function ClipPickerPage() {
  const { id = "" } = useParams();
  const [session, setSession] = useState<Session | null>(null);
  const [missing, setMissing] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let alive = true;
    // Polling stops once the page can no longer change: the session is gone, or no longer waiting.
    const stop = () => clearInterval(t);
    const load = () =>
      api.clipSession(id).then(
        (s) => {
          if (!alive) return;
          setSession(s);
          if (s.status !== "waiting") stop();
        },
        (e: Error) => {
          if (!alive) return;
          // Only "no such session" is final; a dropped connection (a restarting server) is retried.
          if (/^404|No clip session/.test(e.message)) {
            setMissing(true);
            stop();
          }
        },
      );
    const t = setInterval(load, 4000);
    void load();
    return () => {
      alive = false;
      stop();
    };
  }, [id]);

  if (missing && !session) return <div className="fc-rshell"><BackHeader to="/" title="Clips" /><main className="fc-main"><NotHere title={<>These clips aren't <em>here</em></>} message="The clip picker may have been replaced by a newer one." /></main></div>;
  if (!session) return <div className="fc-rshell"><BackHeader to="/" title="Loading clips" /><main className="fc-main"><div className="fc-skel" style={{ height: 200 }} /></main></div>;

  const clips = [...session.picks.clips].sort((a, b) => (a.rank || 999) - (b.rank || 999));
  const src = `/api/clip-sessions/${id}/video`;
  const builds = clips.filter((c) => decisions[c.id] === "build").length;
  const closed = session.status !== "waiting";
  const send = async () => {
    setSending(true);
    try {
      await api.sendClips(
        id,
        clips.map((c) => ({ id: c.id, build: decisions[c.id] === "build", title: titles[c.id] ?? c.hook_title })),
      );
      setSession({ ...session, status: "sent" });
      toast.success("Picks sent", { description: session.listening ? "Your agent has them." : "Your agent gets them when it next asks; they are saved." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fc-rshell">
      <BackHeader to="/" title="Pick clips" />
      <main className="fc-main fc-clips">
        <div className="fc-clip-top">
          <h2 className="fc-h3">{clips.length} proposed clips</h2>
          <span className="fc-caption fc-truncate">{session.picks.picked_by?.returned_model ?? session.picks.picked_by?.requested_model ?? ""}</span>
          <span className="fc-grow" />
          <span className={cn("fc-agent", session.listening && "waiting")} data-testid="clips-agent">
            <span className="dot" />
            {session.status === "sent" ? "Sent" : session.listening ? "Agent listening" : "Agent not listening · picks are saved"}
          </span>
          <button type="button" className="fc-btn primary" disabled={closed || sending || builds === 0} onClick={() => void send()} data-testid="send-picks">
            {sending ? <Loader2 className="fc-i sm fc-spin" /> : <Send className="fc-i sm" />} Send picks{builds ? ` · ${builds}` : ""}
          </button>
        </div>
        {session.status === "sent" && <p className="fc-caption">Picks sent. Ask your agent to apply them if it is not already building.</p>}
        {session.status === "dismissed" && <p className="fc-caption" data-testid="clips-dismissed">This page was closed, so picks can no longer be sent from it. Ask your agent to open the clip picker again.</p>}
        {clips.map((c) => (
          <ClipRow
            key={c.id}
            clip={c}
            src={src}
            decision={decisions[c.id]}
            title={titles[c.id] ?? c.hook_title}
            onDecision={(d) => setDecisions((m) => ({ ...m, [c.id]: d }))}
            onTitle={(t) => setTitles((m) => ({ ...m, [c.id]: t }))}
          />
        ))}
      </main>
    </div>
  );
}
