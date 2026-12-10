import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateClipPicks } from "../src/core/clip-picks.ts";
import { createApp } from "../src/server/app.ts";
import { connectClient, makeFixture, parse } from "./helpers.ts";

let fx: ReturnType<typeof makeFixture>;
let app: ReturnType<typeof createApp>;
let mcp: Awaited<ReturnType<typeof connectClient>>;
const picksFile = path.resolve(import.meta.dirname, "fixtures/clip-picks.json");
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(async () => {
  fx = makeFixture();
  app = createApp(fx.ctx);
  mcp = await connectClient(fx.ctx);
});
afterEach(async () => {
  await mcp.close();
  fs.rmSync(fx.root, { recursive: true, force: true });
});

describe("clip picker", () => {
  it("validates clip-picks.json", () => {
    expect(validateClipPicks(JSON.parse(fs.readFileSync(picksFile, "utf8")))).toEqual([]);
    expect(validateClipPicks({ source_video: "a.mp4", clips: [] })).not.toEqual([]);
    expect(validateClipPicks({ source_video: "a.mp4", clips: [{ id: "x", start_s: 5, end_s: 2, hook_title: "t" }] })[0]).toMatch(/start_s < end_s/);
  });

  it("opens from a file, serves the video, and delivers the chosen clips and titles to wait_for_clip_picks", async () => {
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    expect(opened.clips).toBe(3);
    expect(opened.url).toMatch(/\/clips\/clips-/);

    const page = await (await app.request(`/api/clip-sessions/${opened.sessionId}`)).json();
    expect(page.picks.clips).toHaveLength(3);
    expect(page.videoPath).toBeUndefined();
    expect(page.status).toBe("waiting");
    const video = await app.request(`/api/clip-sessions/${opened.sessionId}/video`);
    expect(video.status).toBe(200);

    // Nothing sent yet: the wait times out as "waiting", and the page sees an agent listening.
    expect(parse(await mcp.call("wait_for_clip_picks", { sessionId: opened.sessionId, timeoutSeconds: 1 })).status).toBe("waiting");
    expect((await (await app.request(`/api/clip-sessions/${opened.sessionId}`)).json()).listening).toBe(true);

    const none = await app.request(`/api/clip-sessions/${opened.sessionId}`, json({ choices: [{ id: "c1", build: false }] }));
    expect(none.status).toBe(400);

    const waiting = mcp.call("wait_for_clip_picks", { sessionId: opened.sessionId, timeoutSeconds: 5 });
    const sent = await app.request(
      `/api/clip-sessions/${opened.sessionId}`,
      json({ choices: [{ id: "c1", build: true, title: "My own title" }, { id: "c2", build: false }, { id: "c3", build: true, title: "Colour with a purpose" }, { id: "nope", build: true }] }),
    );
    expect(sent.status).toBe(200);
    const got = parse(await waiting);
    expect(got.status).toBe("picked");
    expect(got.build.map((c: { id: string; title: string }) => [c.id, c.title])).toEqual([["c1", "My own title"], ["c3", "Colour with a purpose"]]);
    expect(got.build[0].start_s).toBe(0.5);
    expect(got.build[0].context_gaps).toEqual(["Never says what 'the dataset' is"]);
    expect(got.skipped).toEqual(["c2"]);
    expect(path.isAbsolute(got.sourceVideo)).toBe(true);

    // Sending twice is refused; get_clip_picks returns the same answer later.
    expect((await app.request(`/api/clip-sessions/${opened.sessionId}`, json({ choices: [{ id: "c1", build: true }] }))).status).toBe(409);
    expect(parse(await mcp.call("get_clip_picks", { sessionId: opened.sessionId })).build).toHaveLength(2);
  });

  it("reports a missing source video and a bad file clearly", async () => {
    const bad = path.join(fx.root, "bad.json");
    fs.writeFileSync(bad, JSON.stringify({ source_video: "nope.mp4", clips: [{ id: "a", rank: 1, start_s: 0, end_s: 2, hook_title: "t" }] }));
    const r = (await mcp.call("open_clip_picker", { picksPath: bad })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("pass videoPath");
    const ok = parse(await mcp.call("open_clip_picker", { picksPath: bad, videoPath: fx.video }));
    expect(ok.clips).toBe(1);
  });
});

describe("notify hook", () => {
  let server: http.Server;
  let received: unknown[];
  let status = 200;
  let hookUrl: string;
  beforeEach(async () => {
    received = [];
    status = 200;
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        received.push(JSON.parse(body));
        res.statusCode = status;
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook?token=secret-token`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const finish = async (webhook?: string) => {
    const opened = parse(await mcp.call("open_review", { title: "Short", videoPath: fx.video, ...(webhook ? { notifyWebhook: webhook } : {}) }));
    await app.request(`/api/reviews/${opened.reviewId}/comments`, json({ time: 1, text: "Fix the caption" }));
    await app.request(`/api/reviews/${opened.reviewId}/comments`, json({ time: 2, text: "Cut the pause" }));
    const res = await (await app.request(`/api/reviews/${opened.reviewId}/submit`, json({}))).json();
    return { id: opened.reviewId as string, res };
  };

  it("does nothing without a webhook", async () => {
    const { res, id } = await finish();
    expect(res.notice).toBeUndefined();
    expect(received).toHaveLength(0);
    expect((await (await app.request(`/api/reviews/${id}`)).json()).notify).toEqual({ configured: false });
  });

  it("posts the round to the webhook and writes the outbox, with no agent listening", async () => {
    const { id, res } = await finish(hookUrl);
    expect(res.agentListening).toBe(false);
    expect(res.notice.webhook).toBe("sent");
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ event: "round_finished", projectId: id, version: 1, commentCount: 2, agentListening: false });
    expect((received[0] as { reviewUrl: string }).reviewUrl).toContain(`/review/${id}`);
    const outbox = fs.readdirSync(path.join(fx.store.root, "reviews", id, "outbox"));
    expect(outbox).toHaveLength(1);
    const round = JSON.parse(fs.readFileSync(res.notice.outbox, "utf8"));
    expect(round.comments.map((c: { text: string }) => c.text)).toEqual(["Fix the caption", "Cut the pause"]);
    // The page learns what happened, but never the URL.
    const review = await (await app.request(`/api/reviews/${id}`)).json();
    expect(review.notify.configured).toBe(true);
    expect(review.notify.last.webhook).toBe("sent");
    expect(JSON.stringify(review)).not.toContain("secret-token");
    expect(JSON.stringify(res)).not.toContain("secret-token");
  });

  it("still finishes the round and says so when the webhook fails", async () => {
    status = 500;
    const { res } = await finish(hookUrl);
    expect(res.batch.commentIds).toHaveLength(2);
    expect(res.notice.webhook).toBe("failed");
    expect(res.notice.error).toContain("500");
    expect(fs.existsSync(res.notice.outbox)).toBe(true);
    expect(res.notice.error).not.toContain("secret-token");
  });

  it("rejects a non-http webhook and clears with an empty string", async () => {
    const bad = (await mcp.call("open_review", { title: "X", videoPath: fx.video, notifyWebhook: "file:///etc/passwd" })) as { isError?: boolean };
    expect(bad.isError).toBe(true);
    const { id } = await finish(hookUrl);
    parse(await mcp.call("open_review", { reviewId: id, videoPath: fx.video, notifyWebhook: "" }));
    expect((await (await app.request(`/api/reviews/${id}`)).json()).notify.configured).toBe(false);
  });
});
