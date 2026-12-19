import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TranscriptWord } from "../src/core/transcript.ts";
import type { ReviewComment } from "../src/core/types.ts";
import { alignTranscripts, changeFrom, compareVersions, mapTime, type ChangeNote } from "../src/core/version-diff.ts";

/** Words at a steady pace (0.3 s each, 0.1 s apart) from `at`, with optional per-word lengths. */
function say(sentence: string, at = 0, lengths: Record<number, number> = {}): TranscriptWord[] {
  let t = at;
  return sentence.split(/\s+/).filter(Boolean).map((text, i) => {
    const len = lengths[i] ?? 0.3;
    const w = { text, start: Math.round(t * 100) / 100, end: Math.round((t + len) * 100) / 100 };
    t += len + 0.1;
    return w;
  });
}

const comment = (id: string, version: number, time: number, extra: Partial<ReviewComment> = {}): ReviewComment => ({
  id, version, time, kind: "pin", text: `comment ${id}`, status: "sent", createdAt: "2026-12-19T00:00:00Z", ...extra,
});

const compare = (a: TranscriptWord[], b: TranscriptWord[], comments: ReviewComment[] = [], notes: Record<number, ChangeNote[]> = {}) =>
  compareVersions({ from: 1, to: 2, words: new Map([[1, a], [2, b]]), comments, notes: new Map(Object.entries(notes).map(([k, v]) => [Number(k), v])) });

const BASE = "The quick brown fox jumps over the lazy dog. Then it sleeps in the sun all day long. Nobody minds at all.";

describe("compareVersions", () => {
  it("finds an added passage at its new time; the lines after it only move and are not changes", () => {
    const a = say(BASE);
    const b = say(BASE.replace("Then it", "A cat watches from the wall. Then it"));
    const r = compare(a, b);
    expect(r.changes).toHaveLength(1);
    const [c] = r.changes;
    expect(c.kind).toBe("added");
    expect(c.parts).toEqual([{ op: "ins", text: "A cat watches from the wall." }]);
    expect(c.time).toBe(b[9].start);
    expect(c.oldTime).toBe(a[9].start);
    expect(c.before).toBe("jumps over the lazy dog.");
    expect(r.shift).toBeCloseTo(2.4, 1);
  });

  it("puts a cut at the cut point, with its old time and length from the older version", () => {
    const a = say(BASE);
    const b = say(BASE.replace("Then it sleeps in the sun all day long. ", ""));
    const r = compare(a, b);
    expect(r.changes.map((c) => c.kind)).toEqual(["cut"]);
    const [c] = r.changes;
    expect(c.time).toBe(c.end);
    expect(c.time).toBe(b[9].start);
    expect(c.oldTime).toBe(a[9].start);
    expect(c.oldEnd).toBe(a[17].end);
  });

  it("groups a reworded sentence into one change", () => {
    const a = say("It was hard to convince that ELIZA a chatbot built in a very simple way, was not human. The end.");
    const b = say("It was easy to fool by interacting even with ELIZA which was based on a set of very simple rules and could not maintain a real conversation at all. The end.");
    const r = compare(a, b);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].kind).toBe("reworded");
    expect(r.changes[0].parts.map((p) => p.op)).toContain("same");
  });

  it("ignores case and punctuation, so a recognition wobble is no change", () => {
    expect(compare(say(BASE), say(BASE.replace("Then it", "then, it"))).changes).toEqual([]);
  });

  it("finds a re-voiced sentence when the rest of the render kept its exact audio", () => {
    const a = say(BASE);
    // Same words; the second sentence (words 9-17) was re-recorded with new lengths.
    const b = say(BASE, 0, { 10: 0.5, 11: 0.45, 13: 0.2, 15: 0.6 });
    const r = compare(a, b);
    expect(r.changes.map((c) => c.kind)).toEqual(["revoiced"]);
    expect(r.changes[0].parts[0].text).toBe("Then it sleeps in the sun all day long.");
  });

  it("turns re-voice detection off for a human recording, where most word lengths differ", () => {
    const a = say(BASE);
    const lengths = Object.fromEntries(a.map((_, i) => [i, 0.25 + (i % 5) * 0.04]));
    expect(compare(a, say(BASE, 0, lengths)).changes).toEqual([]);
  });

  it("maps times across an insert, and a time in a cut passage to the cut point", () => {
    const a = say(BASE);
    const b = say(BASE.replace("Then it", "A cat watches from the wall. Then it"));
    const al = alignTranscripts(a, b);
    expect(mapTime(al!, a[12].start + 0.1)).toBeCloseTo(b[18].start + 0.1, 2);
    expect(mapTime(al!, a[2].start)).toBe(b[2].start);
    const cut = alignTranscripts(a, say(BASE.replace("Then it sleeps in the sun all day long. ", "")));
    expect(mapTime(cut!, a[12].start)).toBe(a[9].start);
  });

  it("nests comments and notes close to a change, and keeps the rest apart", () => {
    const a = say(BASE);
    const b = say(BASE.replace("Then it", "A cat watches from the wall. Then it"));
    const r = compare(
      a,
      b,
      [comment("near", 1, a[9].start), comment("far", 1, a[20].start), comment("whole", 1, 0, { kind: "general" }), comment("later", 2, 1)],
      { 2: [{ time: b[10].start, text: "Cat drawn on the wall." }, { time: b[0].start, text: "Title card recoloured." }] },
    );
    const added = r.changes.find((c) => c.kind === "added")!;
    expect(added.comments.map((c) => c.id)).toEqual(["near"]);
    expect(added.notes.map((n) => n.text)).toEqual(["Cat drawn on the wall."]);
    const picture = r.changes.find((c) => c.kind === "picture")!;
    expect(picture.notes[0].text).toBe("Title card recoloured.");
    expect(r.loose.map((c) => c.id)).toEqual(["far", "whole"]);
    expect(r.loose[0].mapped).toBeCloseTo(b[26].start, 2);
    expect(r.loose[1].wholeVideo).toBe(true);
  });

  it("lists only the agent's notes while a transcript is missing", () => {
    const r = compareVersions({ from: 1, to: 2, words: new Map([[1, say(BASE)]]), comments: [], notes: new Map([[2, [{ time: 3, text: "New logo." }]]]) });
    expect(r.wordsReady).toBe(false);
    expect(r.changes.map((c) => c.kind)).toEqual(["picture"]);
  });
});

describe("changeFrom", () => {
  const times = [10, 20, 30];
  it("steps from the playhead, not from the last change jumped to", () => {
    expect(changeFrom(times, 0, 1, 1)).toBe(0);
    expect(changeFrom(times, 25, 1, 1)).toBe(2);
    expect(changeFrom(times, 25, -1, 1)).toBe(1);
    // Jumped to change 0 earlier, then played on past change 1: next is change 2.
    expect(changeFrom(times, 23, 1, 1, 0)).toBe(2);
  });
  it("moves on from where a jump landed, even past changes close together, and wraps round", () => {
    expect(changeFrom(times, 19, 1, 1)).toBe(2);
    expect(changeFrom(times, 19, -1, 1)).toBe(0);
    expect(changeFrom([10, 10.5, 30], 9, 1, 1, 0)).toBe(1);
    expect(changeFrom(times, 29, 1, 1)).toBe(0);
    expect(changeFrom(times, 5, -1, 1)).toBe(2);
  });
});

describe("very different versions", () => {
  it("are not compared word by word past MAX_EDITS", () => {
    const many = (n: number, w: string) => say(Array.from({ length: n }, (_, i) => `${w}${i}`).join(" "));
    expect(alignTranscripts(many(30, "a"), many(30, "b"), 20)).toBeNull();
    const r = compareVersions({ from: 1, to: 2, words: new Map([[1, many(1100, "a")], [2, many(1100, "b")]]), comments: [], notes: new Map() });
    expect(r.tooDifferent).toBe(true);
    expect(r.wordsReady).toBe(false);
    expect(r.changes).toEqual([]);
  });
});

// A real six-version review the design was checked against. Its transcripts and comments are not in the repo: point
// VERSION_DIFF_REVIEW at its JSON file (the transcripts beside it) to run this.
const REAL = process.env.VERSION_DIFF_REVIEW;
describe.skipIf(!REAL || !existsSync(REAL))("compareVersions on a real review", () => {
  const load = () => {
    const review = JSON.parse(readFileSync(REAL!, "utf8"));
    const dir = REAL!.replace(/\.json$/, "");
    const words = new Map<number, TranscriptWord[]>();
    for (const v of review.versions) words.set(v.number, JSON.parse(readFileSync(join(dir, "versions", `v${v.number}-transcript.json`), "utf8")).words);
    return (from: number, to: number) => {
      const r = compareVersions({ from, to, words, comments: review.comments, notes: new Map() });
      const kinds: Record<string, number> = {};
      for (const c of r.changes) kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
      return { ...r, kinds };
    };
  };

  it("matches the design note's checks", () => {
    const diff = load();
    const v4v6 = diff(4, 6);
    expect(v4v6.kinds).toEqual({ added: 1 });
    expect(v4v6.changes[0].time).toBeCloseTo(825.1, 0);
    expect(v4v6.shift).toBeCloseTo(21.1, 1);
    expect(diff(5, 6).kinds).toEqual({ cut: 1 });
    expect(diff(3, 4).kinds).toEqual({ added: 3, revoiced: 5 });
    expect(diff(1, 2).kinds).toEqual({ added: 5, reworded: 1, revoiced: 3 });
  });
});
