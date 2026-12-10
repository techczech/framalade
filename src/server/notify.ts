import fs from "node:fs";
import path from "node:path";
import type { Review, RoundNotice } from "../core/types.ts";
import { checkWebhookUrl } from "../core/webhook.ts";

/**
 * Per-project notice for a finished round, for when no agent is in wait_for_feedback. The webhook URL is
 * configuration kept in the data folder (never in the repo, never sent to the browser); the outbox and last notice
 * sit beside it in the project's folder.
 */
const dir = (root: string, reviewId: string) => {
  if (!/^[\w-]+$/.test(reviewId)) throw new Error(`Invalid project id: ${reviewId}`);
  return path.join(root, "reviews", reviewId);
};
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

/** Sets (or, with an empty value, clears) the project's webhook. Throws on a URL that isn't plain http(s). */
export function setNotifyWebhook(root: string, reviewId: string, url: string | null | undefined): void {
  if (!url) {
    // Clearing a hook that was never set leaves no folder behind.
    fs.rmSync(configFile(root, reviewId), { force: true });
    return;
  }
  checkWebhookUrl(url);
  fs.mkdirSync(dir(root, reviewId), { recursive: true });
  fs.writeFileSync(configFile(root, reviewId), JSON.stringify({ webhook: url }), { mode: 0o600 });
}

export const getNotifyWebhook = (root: string, reviewId: string): string | undefined => {
  const hook = readJson<{ webhook?: unknown }>(configFile(root, reviewId))?.webhook;
  return typeof hook === "string" && hook ? hook : undefined;
};

/** What the UI may know: whether a hook is set and what happened last time. Never the URL. */
export function notifyInfo(root: string, reviewId: string): { configured: boolean; last?: RoundNotice } {
  try {
    return { configured: Boolean(getNotifyWebhook(root, reviewId)), last: readJson<RoundNotice>(lastFile(root, reviewId)) };
  } catch {
    return { configured: false };
  }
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

export interface StartedNotice {
  /** What is known now: the outbox is written, the webhook is "pending". */
  notice: RoundNotice;
  /** Resolves with the final notice once the webhook has answered (or failed). Never rejects. */
  done: Promise<RoundNotice>;
}

/** Writes the notice file without ever throwing: the round is already finished and must stay so. */
function saveNotice(root: string, id: string, notice: RoundNotice) {
  try {
    fs.mkdirSync(dir(root, id), { recursive: true });
    fs.writeFileSync(lastFile(root, id), JSON.stringify(notice));
  } catch {
    /* the notice is a convenience; the outbox and the round itself are what matter */
  }
}

/**
 * Called when a round is finished. Does nothing without a webhook. Writes the outbox and a "pending" notice at once,
 * then sends the webhook in the background (`done`), so a slow hook never holds up the answer to Finish review.
 * Never throws: a failure is recorded in the notice.
 */
export function startNotify(root: string, info: RoundInfo): StartedNotice | undefined {
  const id = info.review.id;
  let webhook: string | undefined;
  try {
    webhook = getNotifyWebhook(root, id);
  } catch {
    return undefined;
  }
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
  const notice: RoundNotice = { at, version: info.version, commentCount: info.commentIds.length, agentListening: info.agentListening, webhook: "pending", outbox: "" };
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
  saveNotice(root, id, notice);
  const send = async (): Promise<RoundNotice> => {
    const final: RoundNotice = { ...notice, webhook: "sent" };
    try {
      checkWebhookUrl(webhook);
      const res = await (info.fetch ?? fetch)(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        // A redirect would send the round to an address nobody chose, so it counts as a failure.
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      await res.body?.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400) {
        final.webhook = "failed";
        final.error = `The webhook redirected (${res.status}); redirects are not followed`;
      } else if (!res.ok) {
        final.webhook = "failed";
        final.error = `The webhook answered ${res.status}`;
      }
    } catch (err) {
      final.webhook = "failed";
      // The message may quote the URL; keep only the kind of failure.
      final.error = (err as Error).name === "TimeoutError" ? "The webhook did not answer in 5 seconds" : "The webhook could not be reached";
    }
    // A newer round's notice is not overwritten by a slow older one.
    if (readJson<RoundNotice>(lastFile(root, id))?.at === at) saveNotice(root, id, final);
    return final;
  };
  return { notice, done: send() };
}
