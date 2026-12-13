// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CaptionBand } from "@/components/review/captions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const words = [
  { text: "Reasoning", start: 0, end: 0.5 },
  { text: "models.", start: 0.5, end: 1 },
  { text: "They", start: 2, end: 2.3 },
  { text: "think.", start: 2.3, end: 2.8 },
];

function band(time: number, lineTimed = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<CaptionBand transcript={{ words, paragraphs: [0], lineTimed: lineTimed || undefined }} time={time} />));
  return host.querySelector('[data-testid="captions"]')!;
}

describe("captions under the video", () => {
  it("shows the line being said and marks the spoken word", () => {
    const el = band(0.7);
    expect(el.textContent).toBe("Reasoning models.");
    expect(el.querySelector(".is-reading")?.textContent).toBe("models.");
  });

  it("moves to the next line and leaves the band empty in long silences", () => {
    expect(band(2.1).textContent).toBe("They think.");
    act(() => root!.unmount());
    root = null;
    host?.remove();
    expect(band(10).textContent).toBe("");
  });

  it("marks the whole line when the file timed lines only", () => {
    const el = band(0.2, true);
    expect(el.querySelector(".fc-caption-copy.is-reading")).not.toBeNull();
    expect(el.querySelectorAll("span.is-reading")).toHaveLength(0);
  });
});
