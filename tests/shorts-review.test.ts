import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normaliseClips, validateClipPicks, type ClipPicksFile } from "../src/core/clip-picks.ts";
import { PICK_HEARTBEAT_MS } from "../src/core/store.ts";
import { getClipSession, sendClipChoices, touchClipSession } from "../src/server/clip-picks.ts";
import { setNotifyWebhook } from "../src/server/notify.ts";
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

  it("refuses a source video that is not a video file, however the path is spelled", async () => {
    const secret = path.join(fx.root, "secret.txt");
    fs.writeFileSync(secret, "top secret");
    const file = (source_video: string) => {
      const f = path.join(fx.root, `p-${Math.random().toString(36).slice(2)}.json`);
      fs.writeFileSync(f, JSON.stringify({ source_video, clips: [{ id: "a", rank: 1, start_s: 0, end_s: 2, hook_title: "t" }] }));
      return f;
    };
    const fail = async (args: Record<string, string>) => {
      const r = (await mcp.call("open_clip_picker", args)) as { isError?: boolean; content: { text: string }[] };
      expect(r.isError).toBe(true);
      return r.content[0]!.text;
    };
    expect(await fail({ picksPath: file(secret) })).toContain("video file");
    expect(await fail({ picksPath: file("project/../secret.txt") })).toContain("video file");
    expect(await fail({ picksPath: file("x.mp4"), videoPath: secret })).toContain("video file");
    expect(await fail({ picksPath: file("x.mp4"), videoPath: picksFile })).toContain("video file");
    // A video-looking name that is really a link to something else.
    const link = path.join(fx.root, "innocent.mp4");
    fs.symlinkSync(secret, link);
    expect(await fail({ picksPath: file(link) })).toContain("video file");
    // A session whose stored path was changed to a non-video is refused at serve time too.
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const sessionFile = path.join(fx.store.root, "clip-picks", `${opened.sessionId}.json`);
    const stored = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    fs.writeFileSync(sessionFile, JSON.stringify({ ...stored, videoPath: secret }));
    const res = await app.request(`/api/clip-sessions/${opened.sessionId}/video`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("top secret");
  });

  it("has no HTTP route that creates a session, and tells the page no local paths", async () => {
    const made = await app.request("/api/clip-sessions", json({ picksPath: picksFile }));
    expect(made.status).toBe(404);
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const body = await (await app.request(`/api/clip-sessions/${opened.sessionId}`)).text();
    for (const leak of [fx.root, "picksPath", "videoPath", "source_video", "clip-picks.json"]) expect(body).not.toContain(leak);
  });

  it("streams the clip video with Range support", async () => {
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const size = fs.statSync(fx.video).size;
    const res = await app.request(`/api/clip-sessions/${opened.sessionId}/video`, { headers: { range: "bytes=10-19" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 10-19/${size}`);
    expect((await res.arrayBuffer()).byteLength).toBe(10);
    expect((await app.request(`/api/clip-sessions/${opened.sessionId}/video`, { headers: { range: `bytes=${size + 5}-` } })).status).toBe(416);
  });

  it("needs a JSON content type on every route that changes a session or finishes a round", async () => {
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const plain = (body: string) => ({ method: "POST", headers: { "content-type": "text/plain" }, body });
    expect((await app.request(`/api/clip-sessions/${opened.sessionId}`, plain(JSON.stringify({ choices: [{ id: "c1", build: true }] })))).status).toBe(415);
    expect((await app.request(`/api/clip-sessions/${opened.sessionId}/dismiss`, { method: "POST" })).status).toBe(415);
    expect(getClipSession(fx.store.root, opened.sessionId).status).toBe("waiting");
    const review = parse(await mcp.call("open_review", { title: "Short", videoPath: fx.video }));
    await app.request(`/api/reviews/${review.reviewId}/comments`, json({ time: 1, text: "Fix" }));
    expect((await app.request(`/api/reviews/${review.reviewId}/submit`, plain("{}"))).status).toBe(415);
    expect((await app.request(`/api/reviews/${review.reviewId}/submit`, json({}))).status).toBe(200);
  });

  it("never lets an agent's heartbeat undo what the page sent", async () => {
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const root = fx.store.root;
    const sessionFile = path.join(root, "clip-picks", `${opened.sessionId}.json`);
    const before = fs.readFileSync(sessionFile, "utf8");
    touchClipSession(root, opened.sessionId);
    // The heartbeat is its own file: the session, with its status and choices, is not rewritten.
    expect(fs.readFileSync(sessionFile, "utf8")).toBe(before);
    const beat = path.join(root, "clip-picks", `${opened.sessionId}.beat`);
    const first = fs.statSync(beat).mtimeMs;
    // Throttled to one write per PICK_HEARTBEAT_MS.
    touchClipSession(root, opened.sessionId);
    expect(fs.statSync(beat).mtimeMs).toBe(first);
    expect(PICK_HEARTBEAT_MS).toBeGreaterThan(1000);

    sendClipChoices(root, opened.sessionId, [{ id: "c1", build: true }]);
    touchClipSession(root, opened.sessionId);
    const s = getClipSession(root, opened.sessionId);
    expect(s.status).toBe("sent");
    expect(s.choices).toEqual([{ id: "c1", build: true, title: undefined }]);
  });

  it("keeps the last row per clip and ignores unknown ids when sending", async () => {
    const opened = parse(await mcp.call("open_clip_picker", { picksPath: picksFile }));
    const done = sendClipChoices(fx.store.root, opened.sessionId, [
      { id: "c1", build: false },
      { id: "c1", build: true, title: "  Second wins " },
      { id: "c2", build: true },
      { id: "c2", build: false },
      { id: "zz", build: true },
      null,
    ]);
    expect(done.choices).toEqual([{ id: "c1", build: true, title: "Second wins" }, { id: "c2", build: false, title: undefined }]);
    const got = parse(await mcp.call("get_clip_picks", { sessionId: opened.sessionId }));
    expect(got.build.map((c: { id: string }) => c.id)).toEqual(["c1"]);
    expect(got.skipped).toEqual(["c2"]);
  });

  it("checks the type of every field and normalises to safe shapes", () => {
    const clip = { id: "a", rank: 1, start_s: 0, end_s: 2, hook_title: "t" };
    const check = (over: Record<string, unknown>) => validateClipPicks({ source_video: "a.mp4", clips: [{ ...clip, ...over }] }).join(";");
    expect(check({ scenes: "one" })).toContain("scenes must be a list of strings");
    expect(check({ scenes: [1] })).toContain("scenes");
    expect(check({ context_gaps: "none" })).toContain("context_gaps");
    expect(check({ alt_titles: [null] })).toContain("alt_titles");
    expect(check({ spoken_text: 5 })).toContain("spoken_text");
    expect(check({ rank: "1" })).toContain("rank");
    expect(check({ start_s: "0" })).toContain("start_s");
    expect(check({ hook_title: 7 })).toContain("hook_title");
    expect(validateClipPicks({ source_video: "a.mp4", picked_by: "gemini", clips: [clip] }).join()).toContain("picked_by");
    expect(validateClipPicks({ source_video: "a.mp4", picked_by: { method: 3 }, clips: [clip] }).join()).toContain("picked_by.method");
    expect(validateClipPicks({ source_video: "a.mp4", clips: [clip, null] }).join()).toContain("clips[1] must be an object");
    expect(validateClipPicks({ source_video: 4, clips: [clip] }).join()).toContain("source_video");

    const normal = normaliseClips({
      source_video: "a.mp4",
      clips: [{ ...clip, alt_titles: ["t", "x", "x", "y"], extra: { nested: true } } as never],
    } as ClipPicksFile);
    expect(normal.clips[0]).toEqual({ id: "a", rank: 1, start_s: 0, end_s: 2, spoken_text: "", context_gaps: [], hook_title: "t", alt_titles: ["x", "y"] });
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
  afterEach(() => new Promise<void>((r) => {
    server.closeAllConnections();
    server.close(() => r());
  }));

  /** The webhook goes out after Finish review answers: wait until the notice has settled. */
  const settled = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const last = (await (await app.request(`/api/reviews/${id}`)).json()).notify?.last;
      if (last && last.webhook !== "pending") return last;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("The notice never settled");
  };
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
    expect(res.notice.webhook).toBe("pending");
    expect(fs.existsSync(res.notice.outbox)).toBe(true);
    expect((await settled(id)).webhook).toBe("sent");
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
    const { res, id } = await finish(hookUrl);
    expect(res.batch.commentIds).toHaveLength(2);
    const last = await settled(id);
    expect(last.webhook).toBe("failed");
    expect(last.error).toContain("500");
    expect(fs.existsSync(res.notice.outbox)).toBe(true);
    expect(last.error).not.toContain("secret-token");
  });

  it("rejects a non-http webhook and clears with an empty string", async () => {
    const bad = (await mcp.call("open_review", { title: "X", videoPath: fx.video, notifyWebhook: "file:///etc/passwd" })) as { isError?: boolean };
    expect(bad.isError).toBe(true);
    const { id } = await finish(hookUrl);
    parse(await mcp.call("open_review", { reviewId: id, videoPath: fx.video, notifyWebhook: "" }));
    expect((await (await app.request(`/api/reviews/${id}`)).json()).notify.configured).toBe(false);
  });

  it("answers Finish review at once even when the webhook never answers", async () => {
    server.removeAllListeners("request");
    server.on("request", () => {
      /* never answers */
    });
    const started = Date.now();
    const { res, id } = await finish(hookUrl);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(res.notice.webhook).toBe("pending");
    expect((await (await app.request(`/api/reviews/${id}`)).json()).notify.last.webhook).toBe("pending");
  });

  it("does not follow a redirect, and reads it as a failure", async () => {
    let followed = 0;
    const target = http.createServer((_req, res) => {
      followed++;
      res.end("ok");
    });
    await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
    server.removeAllListeners("request");
    server.on("request", (_req, res) => {
      res.statusCode = 302;
      res.setHeader("location", `http://127.0.0.1:${(target.address() as AddressInfo).port}/elsewhere`);
      res.end();
    });
    const { id } = await finish(hookUrl);
    const last = await settled(id);
    target.close();
    expect(last.webhook).toBe("failed");
    expect(last.error).toContain("redirect");
    expect(followed).toBe(0);
  });

  it("still finishes the round when the notice cannot be written", async () => {
    const opened = parse(await mcp.call("open_review", { title: "Short", videoPath: fx.video, notifyWebhook: hookUrl }));
    // A folder where the notice file should go makes every write of it fail.
    fs.mkdirSync(path.join(fx.store.root, "reviews", opened.reviewId, "last-notice.json"));
    await app.request(`/api/reviews/${opened.reviewId}/comments`, json({ time: 1, text: "Fix" }));
    const res = await app.request(`/api/reviews/${opened.reviewId}/submit`, json({}));
    expect(res.status).toBe(200);
    expect((await res.json()).batch.commentIds).toHaveLength(1);
  });

  it("refuses webhooks with credentials or other schemes, and bad project ids", () => {
    const root = fx.store.root;
    expect(() => setNotifyWebhook(root, "abc", "https://user:pass@example.com/hook")).toThrow(/user:password/);
    expect(() => setNotifyWebhook(root, "abc", "ftp://example.com/hook")).toThrow(/http or https/);
    expect(() => setNotifyWebhook(root, "abc", "not a url")).toThrow();
    expect(() => setNotifyWebhook(root, "../../escape", "https://example.com/hook")).toThrow(/Invalid project id/);
    expect(() => setNotifyWebhook(root, "../../escape", null)).toThrow(/Invalid project id/);
    expect(fs.existsSync(path.join(root, "reviews", "abc"))).toBe(false);
  });

  it("clearing a webhook that was never set creates nothing", () => {
    setNotifyWebhook(fx.store.root, "ghost-project", null);
    expect(fs.existsSync(path.join(fx.store.root, "reviews", "ghost-project"))).toBe(false);
  });

  it("checks the webhook before open_review opens or changes anything", async () => {
    for (const bad of ["file:///etc/passwd", "https://user:pass@example.com/", "nope"]) {
      const r = (await mcp.call("open_review", { title: "Never made", videoPath: fx.video, notifyWebhook: bad })) as { isError?: boolean };
      expect(r.isError).toBe(true);
    }
    expect(parse(await mcp.call("list_reviews", {})).reviews ?? parse(await mcp.call("list_reviews", {}))).toEqual([]);
  });
});
