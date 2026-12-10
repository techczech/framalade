/** Checks a project's notify webhook URL. Pure, so the MCP tool can refuse a bad one before it changes anything. */
export function checkWebhookUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("The webhook is not a valid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The webhook must be an http or https URL");
  if (u.username || u.password) throw new Error("Put the webhook's secret in the path or query, not as user:password in the URL");
  return u;
}
