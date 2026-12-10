import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BRAND } from "../core/brand.ts";
import { type CoreContext, createMcpServer as createCoreMcpServer } from "../core/mcp.ts";
import type { ChooseSavePath } from "./save-dialog.ts";
import type { CatalogStatus } from "./catalog.ts";
import { chosenClips, createClipSession, getClipSession, isClipSessionListening, touchClipSession } from "./clip-picks.ts";
import { setNotifyWebhook } from "./notify.ts";
import { createShareHooks, type ShareOptions } from "./share.ts";
import { currentSkillVersion } from "./skill.ts";
import { UPDATE_COMMAND } from "./update.ts";

/** The local app's context: the core one, minus what this computer fills in, plus options for the HTTP routes. */
export interface McpContext extends Omit<CoreContext, "skillVersion" | "updateCommand" | "share"> {
  /** Replaces the npm registry lookup behind the UI's "new version" notice (tests). */
  fetchLatestVersion?: () => Promise<string | null>;
  /** Where the save dialog for "Download video" starts, and where it saves without one. Defaults to Downloads (tests). */
  downloadsDir?: string;
  /** Replaces the system save dialog behind "Download video" (tests). */
  chooseSavePath?: ChooseSavePath;
  /** Folders checked for installed copies of the skill. Defaults to the global skill folders (tests). */
  skillDirs?: string[];
  /** The playbook catalog's state for `/api/catalog`. Absent means the catalog isn't set up (tests). */
  catalog?: () => CatalogStatus;
  /** Replaces how sharing reaches Framalade Cloud (tests), or `false` to leave sharing off. */
  share?: ShareOptions | false;
}

/** The MCP server for this computer: the core tools with the installed skill's version. */
export function createMcpServer(ctx: McpContext): McpServer {
  const { share, ...rest } = ctx;
  const server = createCoreMcpServer({
    ...rest,
    setNotifyWebhook: (id, url) => setNotifyWebhook(ctx.store.root, id, url),
    skillVersion: currentSkillVersion(),
    updateCommand: UPDATE_COMMAND,
    share: BRAND.cloud && share !== false ? createShareHooks(ctx.store, share) : undefined,
  });
  registerClipTools(server, ctx);
  return server;
}

const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 2) }] });
const fail = (err: unknown) => ({ isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The clip picker: show a clip-picks.json to the user, then collect their Build/Skip choices (like open_picker / wait_for_pick). */
function registerClipTools(server: McpServer, ctx: McpContext) {
  const root = ctx.store.root;
  const result = (id: string) => {
    const s = getClipSession(root, id);
    if (s.status === "sent") return { status: "picked", sessionId: id, ...chosenClips(s), next: "Build a 9:16 version of each clip in `build` with its `title`, then open each render with open_review so the user can review it." };
    if (s.status === "dismissed") return { status: "dismissed", sessionId: id, next: "The user closed the page without sending picks. Ask them in chat what they want." };
    return undefined;
  };
  server.registerTool(
    "open_clip_picker",
    {
      title: "Open the clip picker",
      description:
        "Shows a clip-picks.json (clips proposed from a source video) on a Framalade page: each clip plays in place with its spoken text, hook title (alternatives selectable or editable), context gaps and a Build / Skip choice. Returns { sessionId, url }. Open the url, post it in chat as a clickable link, then call wait_for_clip_picks right away.",
      inputSchema: {
        picksPath: z.string().describe("Absolute path to clip-picks.json"),
        videoPath: z.string().optional().describe("Absolute path to the source video, when source_video in the file is not a path that exists"),
      },
    },
    async ({ picksPath, videoPath }) => {
      try {
        const s = createClipSession(root, picksPath, videoPath);
        return text({ sessionId: s.id, url: `${ctx.baseUrl}/clips/${s.id}`, clips: s.picks.clips.length, next: "Open the url, post it in chat as a clickable markdown link, then call wait_for_clip_picks with this sessionId right away." });
      } catch (err) {
        return fail(err);
      }
    },
  );
  server.registerTool(
    "wait_for_clip_picks",
    {
      title: "Wait for the user's clip picks",
      description:
        "Blocks until the user presses 'Send picks' on the clip picker page, then returns { status: 'picked', build: [clips with the chosen title], skipped: [ids] }. Returns { status: 'waiting' } after ~50 s: call again with the same sessionId. Returns { status: 'dismissed' } if the page was closed.",
      inputSchema: { sessionId: z.string(), timeoutSeconds: z.number().min(1).max(300).optional() },
    },
    async ({ sessionId, timeoutSeconds }, extra) => {
      try {
        const end = Date.now() + (timeoutSeconds ?? 50) * 1000;
        for (;;) {
          touchClipSession(root, sessionId);
          const done = result(sessionId);
          if (done) return text(done);
          if (Date.now() >= end || extra.signal.aborted) break;
          await sleep(Math.min(500, Math.max(0, end - Date.now())));
        }
        return text({ status: "waiting", sessionId, next: "No picks yet. Call wait_for_clip_picks again with the same sessionId. After about 10 minutes of waiting, stop and tell the user to press Send picks and say 'apply my clip picks'." });
      } catch (err) {
        return fail(err);
      }
    },
  );
  server.registerTool(
    "get_clip_picks",
    {
      title: "Get the user's clip picks",
      description: "Returns the picks the user sent from the clip picker without waiting. Use when the user says 'apply my clip picks'.",
      inputSchema: { sessionId: z.string() },
    },
    async ({ sessionId }) => {
      try {
        const s = getClipSession(root, sessionId);
        return text(result(sessionId) ?? { status: "waiting", sessionId, listening: isClipSessionListening(s), next: "The user has not sent picks yet." });
      } catch (err) {
        return fail(err);
      }
    },
  );
}
