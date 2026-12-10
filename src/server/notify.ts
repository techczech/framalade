import fs from "node:fs";
import path from "node:path";
import type { Review, RoundNotice } from "../core/types.ts";

/**
 * Per-project notice for a finished round, for when no agent is in wait_for_feedback. The webhook URL is
 * configuration kept in the data folder (never in the repo, never sent to the browser); the outbox and last notice
 * sit beside it in the project's folder.
 */
const dir = (root: string, reviewId: string) => path.join(root, "reviews", reviewId);
const configFile = (root: string, id: string) => path.join(dir(root, id), "notify.json");
const lastFile = (root: string, id: string) => path.join(dir(root, id), "last-notice.json");
export const outboxDir = (root: string, id: string) => path.join(dir(root, id), "outbox");

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** Sets (or, with an empty value, clears) the project's webhook. Throws on a URL that isn't http(s). */
export function setNotifyWebhook(root: string, reviewId: string, url: string | null | undefined): void {
  fs.mkdirSync(dir(root, reviewId), { recursive: true });
  if (!url) {
    fs.rmSync(configFile(root, reviewId), { force: true });
    return;
  }
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The webhook must be an http or https URL");
  fs.writeFileSync(configFile(root, reviewId), JSON.stringify({ webhook: url }), { mode: 0o600 });
}

export const getNotifyWebhook = (root: string, reviewId: string): string | undefined => readJson<{ webhook?: string }>(configFile(root, reviewId))?.webhook;

/** What the UI may know: whether a hook is set and what happened last time. Never the URL. */
export function notifyInfo(root: string, reviewId: string): { configured: boolean; last?: RoundNotice } {
  return { configured: Boolean(getNotifyWebhook(root, reviewId)), last: readJson<RoundNotice>(lastFile(root, reviewId)) };
}

export const noticeMtime = (root: string, id: string): number => {
  try {
    return fs.statSync(lastFile(root, id)).mtimeMs;
  } catch {
    return 0;
  }
};

export interface RoundInfo {
  review: Review;
  version: number;
  batchId: string;
  commentIds: string[];
  reviewUrl: string;
  agentListening: boolean;
  fetch?: typeof fetch;
}

/** Called when a round is finished. Does nothing without a webhook. Never throws: a failure is recorded in the notice. */
export async function notifyRound(root: string, info: RoundInfo): Promise<RoundNotice | undefined> {
  const id = info.review.id;
  const webhook = getNotifyWebhook(root, id);
  if (!webhook) return undefined;
  const at = new Date().toISOString();
  const payload = {
    event: "round_finished",
    projectId: id,
    title: info.review.title,
    version: info.version,
    commentCount: info.commentIds.length,
    reviewUrl: info.reviewUrl,
    agentListening: info.agentListening,
    at,
  };
  const notice: RoundNotice = { at, version: info.version, commentCount: info.commentIds.length, agentListening: info.agentListening, webhook: "sent", outbox: "" };
  // The outbox holds the full round, so the comments are readable even if the webhook never arrives.
  try {
    const ids = new Set(info.commentIds);
    const out = outboxDir(root, id);
    fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, `v${info.version}-${info.batchId}.json`);
    const comments = info.review.comments
      .filter((c) => ids.has(c.id))
      .map((c) => ({ id: c.id, time: c.time, endTime: c.endTime, panel: c.panel, text: c.text, wordEdit: c.wordEdit }));
    fs.writeFileSync(file, JSON.stringify({ ...payload, comments }, null, 2));
    notice.outbox = file;
  } catch (err) {
    notice.outboxError = (err as Error).message;
  }
  try {
    const res = await (info.fetch ?? fetch)(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      notice.webhook = "failed";
      notice.error = `The webhook answered ${res.status}`;
    }
  } catch (err) {
    notice.webhook = "failed";
    // The message may quote the URL; keep only the kind of failure.
    notice.error = (err as Error).name === "TimeoutError" ? "The webhook did not answer in 5 seconds" : "The webhook could not be reached";
  }
  fs.writeFileSync(lastFile(root, id), JSON.stringify(notice));
  return notice;
}
