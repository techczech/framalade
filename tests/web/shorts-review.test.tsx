// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentLine, Handoff } from "@/components/review/dock";
import { Player } from "@/components/review/player";
import { TranscriptPanel } from "@/components/review/transcript";
import { searchTranscript, transcriptOutline } from "../../src/core/transcript";
import { ClipPickerPage } from "@/pages/clip-picker-page";
import { PLATFORM_OVERLAYS } from "@/lib/platform-safe-areas";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!globalThis.ResizeObserver) globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});
const mount = async (el: React.ReactElement) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
  return host;
};
const click = (el: Element | null) => act(async () => void (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));

async function player(w: number, h: number) {
  const el = await mount(
    <Player src="/v.mp4" pins={[]} floating={[]} selectedId={null} showHint={false} interactive onController={() => {}} onFrameClick={() => {}} onPinClick={() => {}} />,
  );
  const video = el.querySelector("video")!;
  Object.defineProperty(video, "videoWidth", { value: w });
  Object.defineProperty(video, "videoHeight", { value: h });
  await act(async () => void video.dispatchEvent(new Event("loadedmetadata")));
  return el;
}

describe("phone preview", () => {
  it("is offered for a portrait video, with platform overlays drawn from the data file", async () => {
    const el = await player(1080, 1920);
    expect(el.querySelector("[data-testid=phone-toggle]")).toBeTruthy();
    expect(el.querySelector(".frame.phone")).toBeNull();
    await click(el.querySelector("[data-testid=phone-toggle]"));
    expect(el.querySelector(".frame.phone")).toBeTruthy();
    expect(el.querySelector("[data-testid=platform-overlay]")).toBeNull();
    await click(el.querySelector("[data-testid=overlay-shorts]"));
    const shorts = PLATFORM_OVERLAYS.find((o) => o.id === "shorts")!;
    expect(el.querySelectorAll("[data-testid=platform-overlay] .rect")).toHaveLength(shorts.rects.length);
    expect(el.querySelector("[data-testid=platform-overlay]")!.textContent).toContain("Buttons");
    await click(el.querySelector("[data-testid=overlay-linkedin]"));
    expect(el.querySelector("[data-testid=platform-overlay]")!.textContent).toContain("Caption and actions");
    await click(el.querySelector("[data-testid=phone-toggle]"));
    expect(el.querySelector("[data-testid=platform-overlay]")).toBeNull();
  });

  it("is not offered for a landscape video", async () => {
    const el = await player(1920, 1080);
    expect(el.querySelector("[data-testid=phone-toggle]")).toBeNull();
  });

  it("keeps every rectangle inside the frame", () => {
    for (const o of PLATFORM_OVERLAYS) for (const r of o.rects) expect(r.x + r.w <= 100 && r.y + r.h <= 100 && r.x >= 0 && r.y >= 0).toBe(true);
  });
});

describe("agent status beside Finish review", () => {
  it("says the notice goes to the webhook when no agent is listening", async () => {
    let el = await mount(<AgentLine listening={false} hook />);
    expect(el.textContent).toContain("webhook and outbox");
    act(() => root?.unmount());
    el = await mount(<AgentLine listening hook />);
    expect(el.textContent).toContain("Agent listening");
    act(() => root?.unmount());
    el = await mount(<AgentLine listening={false} />);
    expect(el.textContent).toContain("you'll paste one line after");
  });

  it("tells what happened to the notice after finishing", async () => {
    const notice = { at: "2026-12-10T10:00:00Z", version: 1, commentCount: 2, agentListening: false, webhook: "failed" as const, error: "The webhook answered 500", outbox: "/x/outbox/v1.json" };
    const el = await mount(<Handoff reviewId="r1" delivered={false} listening={false} count={2} nextVersion={2} notice={notice} onReopen={async () => {}} />);
    expect(el.querySelector("[data-testid=round-notice]")!.textContent).toContain("Webhook failed (The webhook answered 500)");
    expect(el.querySelector("[data-testid=round-notice]")!.textContent).toContain("outbox");
  });
});

describe("clip picker page", () => {
  const session = {
    id: "clips-1",
    createdAt: "2026-12-10T10:00:00Z",
    status: "waiting",
    picksPath: "/x/clip-picks.json",
    listening: true,
    picks: {
      source_video: "v.mp4",
      picked_by: { returned_model: "gemini-test-001" },
      clips: [
        { id: "c1", rank: 1, start_s: 0.5, end_s: 3.5, spoken_text: "First words", context_gaps: ["Never says what the dataset is"], hook_title: "Hook one", alt_titles: ["Alt one"] },
        { id: "c2", rank: 2, start_s: 4, end_s: 7, spoken_text: "Second words", context_gaps: [], hook_title: "Hook two", alt_titles: [] },
      ],
    },
  };

  it("lists clips with their text and gaps, and sends the chosen clips with the edited titles", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          sent.push(JSON.parse(init.body as string));
          return new Response(JSON.stringify({ status: "sent" }), { headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify(session), { headers: { "content-type": "application/json" } });
      }),
    );
    const el = await mount(
      <MemoryRouter initialEntries={["/clips/clips-1"]}>
        <Routes>
          <Route path="/clips/:id" element={<ClipPickerPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(el.textContent).toContain("First words");
    expect(el.querySelector("[data-testid=gaps-c1]")!.textContent).toContain("Never says what the dataset is");
    expect(el.querySelector("[data-testid=gaps-c2]")).toBeNull();
    expect(el.querySelector("video")!.getAttribute("src")).toBe("/api/clip-sessions/clips-1/video#t=0.5");
    const send = el.querySelector("[data-testid=send-picks]") as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    await click(el.querySelector("[data-testid=build-c1]"));
    await click(el.querySelector("[data-testid=skip-c2]"));
    await click([...el.querySelectorAll("#root button, button")].find((b) => b.textContent === "Alt one")!);
    expect((el.querySelector("[data-testid=title-c1]") as HTMLInputElement).value).toBe("Alt one");
    expect(send.disabled).toBe(false);
    await click(send);
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    expect(sent[0]).toEqual({ choices: [{ id: "c1", build: true, title: "Alt one" }, { id: "c2", build: false, title: "Hook two" }] });
    vi.unstubAllGlobals();
  });
});

describe("transcript navigation", () => {
  // 3 paragraphs of 20 words, one word a second, 3 s pauses between them: starts at 0, 23, 46.
  const words = Array.from({ length: 60 }, (_, i) => ({ text: `w${i}`, start: i + Math.floor(i / 20) * 3, end: i + Math.floor(i / 20) * 3 + 0.8 }));
  const transcript = { words, paragraphs: [0, 20, 40] };

  it("builds an outline from paragraphs, about a section per target length, named by the first words", () => {
    const o = transcriptOutline(transcript, 20);
    expect(o.map((s) => s.word)).toEqual([0, 20, 40]);
    expect(o[1]!.label).toBe("w20 w21 w22 w23 w24 w25 w26 w27…");
    expect(transcriptOutline(transcript, 45).map((s) => s.word)).toEqual([0, 40]);
    expect(transcriptOutline({ words: [], paragraphs: [] })).toEqual([]);
  });

  it("has paragraph times, an outline that jumps, and frames on request", async () => {
    const seeks: number[] = [];
    const el = await mount(<TranscriptPanel transcript={transcript} time={25} playing={false} canComment={false} range={null} onSeek={(t) => seeks.push(t)} onRange={() => {}} frameSource="/v.mp4" />);
    const times = [...el.querySelectorAll("[data-testid=para-time]")];
    expect(times.map((t) => t.textContent)).toEqual(["0:00", "0:23", "0:46"]);
    await click(times[1]!);
    expect(seeks).toEqual([23]);
    expect(el.querySelector("p.now")!.getAttribute("data-p")).toBe("20");
    expect(el.querySelector("[data-testid=outline]")).toBeNull();
    await click(el.querySelector("[data-testid=outline-toggle]"));
    const items = el.querySelectorAll("[data-testid=outline-item]");
    expect(items.length).toBeGreaterThan(0);
    await click(items[items.length - 1]!);
    expect(seeks.at(-1)).toBe(words[40]!.start);
    expect(el.querySelector("[data-testid=para-frame]")).toBeNull();
    await click(el.querySelector("[data-testid=frames-toggle]"));
    expect(el.querySelectorAll("[data-testid=para-frame]")).toHaveLength(3);
  });

  it("leaves the Frames switch out without a video file", async () => {
    const el = await mount(<TranscriptPanel transcript={transcript} time={0} playing={false} canComment={false} range={null} onSeek={() => {}} onRange={() => {}} />);
    expect(el.querySelector("[data-testid=frames-toggle]")).toBeNull();
    expect(el.querySelector("[data-testid=outline-toggle]")).toBeTruthy();
  });
});

describe("transcript search", () => {
  const said = "So the model starts reasoning here. Reasoning takes time, and then the answer comes out. Nothing else to see";
  const words = said.split(" ").map((text, i) => ({ text, start: i, end: i + 0.8 }));
  // Paragraphs: words 0-5, 6-13, 14-end.
  const transcript = { words, paragraphs: [0, 6, 14] };
  const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const key = (el: Element, k: string, shiftKey = false) =>
    act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true })));

  it("finds matches ignoring case, across word breaks and inside words", () => {
    expect(searchTranscript(words, "reasoning")).toEqual([{ from: 4, to: 4 }, { from: 6, to: 6 }]);
    expect(searchTranscript(words, "  THE   answer ")).toEqual([{ from: 11, to: 12 }]);
    expect(searchTranscript(words, "reason")).toHaveLength(2);
    expect(searchTranscript(words, "zebra")).toEqual([]);
    expect(searchTranscript(words, "   ")).toEqual([]);
    expect(searchTranscript([], "x")).toEqual([]);
  });

  it("highlights matches, counts them, steps with Enter and Shift+Enter, narrows to matching paragraphs and clears with Esc", async () => {
    const seeks: number[] = [];
    const el = await mount(<TranscriptPanel transcript={transcript} time={0} playing={false} canComment={false} range={null} onSeek={(t) => seeks.push(t)} onRange={() => {}} />);
    const input = el.querySelector<HTMLInputElement>("[data-testid=transcript-search]")!;
    expect(el.querySelector("[data-testid=search-count]")).toBeNull();
    await type(input, "Reasoning");
    expect([...el.querySelectorAll(".hit")].map((h) => h.getAttribute("data-i"))).toEqual(["4", "6"]);
    expect(el.querySelector("[data-testid=search-count]")!.textContent).toBe("1 of 2");
    await act(async () => void (await new Promise((r) => requestAnimationFrame(r))));
    expect(el.querySelector(".hit.cur")!.getAttribute("data-i")).toBe("4");
    await key(input, "Enter");
    expect(el.querySelector("[data-testid=search-count]")!.textContent).toBe("2 of 2");
    expect(el.querySelector(".hit.cur")!.getAttribute("data-i")).toBe("6");
    await key(input, "Enter");
    expect(el.querySelector("[data-testid=search-count]")!.textContent).toBe("1 of 2");
    await key(input, "Enter", true);
    expect(el.querySelector("[data-testid=search-count]")!.textContent).toBe("2 of 2");

    expect(el.querySelectorAll("p[data-p]")).toHaveLength(3);
    await click(el.querySelector("[data-testid=search-only]"));
    expect([...el.querySelectorAll("p[data-p]")].map((p) => p.getAttribute("data-p"))).toEqual(["0", "6"]);

    // Clicking a matching word still seeks.
    await click(el.querySelector("[data-i='6']"));
    el.querySelector("[data-i='6']")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(seeks.at(-1)).toBe(6);

    await key(input, "Escape");
    expect(input.value).toBe("");
    expect(el.querySelectorAll(".hit")).toHaveLength(0);
    expect(el.querySelectorAll("p[data-p]")).toHaveLength(3);
    expect(el.querySelector("[data-testid=search-count]")).toBeNull();
  });

  it("says when nothing matches, and the clear button resets", async () => {
    const el = await mount(<TranscriptPanel transcript={transcript} time={0} playing={false} canComment={false} range={null} onSeek={() => {}} onRange={() => {}} />);
    const input = el.querySelector<HTMLInputElement>("[data-testid=transcript-search]")!;
    await type(input, "zebra");
    expect(el.querySelector("[data-testid=search-count]")!.textContent).toBe("No matches");
    expect(el.querySelector<HTMLButtonElement>("[data-testid=search-next]")!.disabled).toBe(true);
    await click(el.querySelector("[data-testid=search-clear]"));
    expect(input.value).toBe("");
    expect(el.querySelector("[data-testid=search-clear]")).toBeNull();
  });

  it("stops following playback while a search is on, and pressing play doesn't bring it back", async () => {
    const props = { transcript, canComment: false, range: null, onSeek: () => {}, onRange: () => {} };
    const el = await mount(<TranscriptPanel {...props} time={2} playing={false} />);
    expect(el.querySelector("[data-testid=follow-toggle]")).toBeNull();
    await type(el.querySelector<HTMLInputElement>("[data-testid=transcript-search]")!, "answer");
    expect(el.querySelector("[data-testid=follow-toggle]")).toBeTruthy();
    await act(async () => root!.render(<TranscriptPanel {...props} time={3} playing />));
    expect(el.querySelector("[data-testid=follow-toggle]")).toBeTruthy();
  });
});

