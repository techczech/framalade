// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CaptionBand, captionLineChange, captionTokens } from "@/components/review/captions";
import type { PlacedEdit, WordEditChange } from "@/components/review/transcript";
import type { ReviewComment } from "@/lib/api";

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

describe("editing a caption in place", () => {
  const line = [
    { text: "the", start: 0, end: 0.3 },
    { text: "game", start: 0.3, end: 0.6 },
    { text: "was", start: 0.6, end: 0.9 },
    { text: "one.", start: 0.9, end: 1.2 },
  ];
  const tokens = captionTokens(line, [], 0, 4);

  it("turns the typed line into a change of just the words that differ", () => {
    expect(captionLineChange(line, tokens, "the game was won.", [])).toEqual({ start: 0.9, end: 1.2, original: "one.", replacement: "won.", replaces: [] });
    expect(captionLineChange(line, tokens, "the  game was one. ", [])).toBeNull();
    // Words added sit on a neighbour as spoken; words removed become a cut.
    expect(captionLineChange(line, tokens, "the chess game was one.", [])).toMatchObject({ original: "the", replacement: "the chess" });
    expect(captionLineChange(line, tokens, "the game one.", [])).toMatchObject({ original: "was", replacement: "" });
  });

  it("reads earlier changes, widens to them and replaces them, or refuses sent ones", () => {
    const edit: PlacedEdit = { id: "c1", from: 1, to: 1, original: "game", replacement: "match", editable: true };
    const t = captionTokens(line, [edit], 0, 4);
    expect(t.map((x) => x.text)).toEqual(["the", "match", "was", "one."]);
    expect(captionLineChange(line, t, "the big contest was one.", [edit])).toEqual({ start: 0.3, end: 0.6, original: "game", replacement: "big contest", replaces: ["c1"] });
    expect(captionLineChange(line, t, "the big match was one.", [edit])).toMatchObject({ original: "the", replacement: "the big", replaces: [] });
    expect(captionLineChange(line, t, "the match is one.", [{ ...edit, editable: false }])).toMatchObject({ original: "was", replacement: "is", replaces: [] });
    expect(captionLineChange(line, t, "the contest was one.", [{ ...edit, editable: false }])).toBe("locked");
  });

  function editable(onWordEdit: (c: WordEditChange) => Promise<boolean>, extra: { onPause?(): void; onHide?(): void; comments?: ReviewComment[] } = {}) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<CaptionBand transcript={{ words: line, paragraphs: [0] }} time={0.4} canEdit onWordEdit={onWordEdit} {...extra} />));
    return host.querySelector<HTMLElement>('[data-testid="captions"]')!;
  }
  const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

  it("pauses on click, opens the line for typing, and Enter saves the change", async () => {
    const saved: WordEditChange[] = [];
    let paused = 0;
    const el = editable(async (c) => (saved.push(c), true), { onPause: () => paused++ });
    await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(paused).toBe(1);
    const box = el.querySelector<HTMLElement>('[data-testid="caption-edit"]')!;
    expect(box.textContent).toBe("the game was one.");
    box.textContent = "the game was won.";
    await key(box, "Enter");
    expect(saved).toEqual([{ start: 0.9, end: 1.2, original: "one.", replacement: "won.", replaces: [] }]);
    expect(el.querySelector('[data-testid="caption-edit"]')).toBeNull();
  });

  it("Esc cancels without saving, and the hide button hides without pausing", async () => {
    const saved: WordEditChange[] = [];
    let paused = 0;
    let hidden = 0;
    const el = editable(async (c) => (saved.push(c), true), { onPause: () => paused++, onHide: () => hidden++ });
    await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const box = el.querySelector<HTMLElement>('[data-testid="caption-edit"]')!;
    box.textContent = "something else";
    await key(box, "Escape");
    expect(saved).toEqual([]);
    expect(el.querySelector('[data-testid="caption-edit"]')).toBeNull();
    await act(async () => void el.querySelector('[data-testid="captions-hide"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(hidden).toBe(1);
    expect(paused).toBe(1);
  });

  it("only pauses when the version can't be edited", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    let paused = 0;
    act(() => root!.render(<CaptionBand transcript={{ words: line, paragraphs: [0] }} time={0.4} onPause={() => paused++} onWordEdit={async () => true} />));
    const el = host.querySelector('[data-testid="captions"]')!;
    await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(paused).toBe(1);
    expect(el.querySelector('[data-testid="caption-edit"]')).toBeNull();
  });
});

