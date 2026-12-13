import { useMemo, useState } from "react";
import type { Transcript } from "@/lib/api";
import { captionLines } from "../../../core/transcript";
import { cn } from "@/lib/utils";
import { wordIndexAt } from "./transcript";

/** A line stays up this long after its last word, so short pauses don't blank the band. */
const LINGER = 1.2;

/**
 * The line being said, under the video (never over it), with the spoken word marked as it is said. A transcript that
 * only timed whole lines marks the line instead. The band keeps its height when nothing is said, so the page doesn't
 * jump.
 */
export function CaptionBand({ transcript, time }: { transcript: Transcript; time: number }) {
  const { words } = transcript;
  const lines = useMemo(() => captionLines(transcript), [transcript]);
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
  return (
    <div className="fc-captions" data-testid="captions" aria-live="off">
      {shown && (
        <div className={cn("fc-caption-copy", transcript.lineTimed && time < words[to - 1]!.end && "is-reading")}>
          {words.slice(from, to).map((w, k) => (
            <span key={from + k}>
              {k > 0 && " "}
              <span className={cn(!transcript.lineTimed && from + k === spoken && "is-reading")}>{w.text}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

const CAPTIONS_KEY = "framalade.captions";

/** Captions are on unless the viewer turned them off; the choice is kept in this browser. */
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
