import { describe, expect, it } from "vitest";
import { spreadMarkers } from "@/components/review/filmstrip";

describe("comment markers on the filmstrip", () => {
  it("leaves markers that already have room where their time falls", () => {
    expect(spreadMarkers([50, 120, 300], 600)).toEqual([50, 120, 300]);
  });

  it("nudges close markers apart", () => {
    expect(spreadMarkers([100, 105, 110], 600)).toEqual([100, 121, 142]);
  });

  it("keeps a crowd near the end inside the strip instead of pushing it past the edge", () => {
    const xs = Array.from({ length: 8 }, (_, i) => 560 + i * 4);
    const placed = spreadMarkers(xs, 600);
    expect(Math.max(...placed)).toBeLessThanOrEqual(600 - 12);
    for (let i = 1; i < placed.length; i++) expect(placed[i]! - placed[i - 1]!).toBeGreaterThanOrEqual(21 - 1e-9);
  });

  it("squeezes markers closer when there are too many to fit, still inside both ends", () => {
    const placed = spreadMarkers(Array.from({ length: 40 }, (_, i) => i * 10), 400);
    expect(placed[0]).toBeGreaterThanOrEqual(12);
    expect(placed.at(-1)).toBeLessThanOrEqual(388);
    for (let i = 1; i < placed.length; i++) expect(placed[i]!).toBeGreaterThan(placed[i - 1]!);
  });

  it("keeps a marker at the very start off the left edge", () => {
    expect(spreadMarkers([0, 2], 600)).toEqual([12, 33]);
  });
});
