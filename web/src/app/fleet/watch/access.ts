/** Only return endpoints explicitly prepared by the operator for view-only RFB. */
export function watchEndpoints(userId: string, viewers = "", config = "{}"): Map<string, string> {
  const endpoints = new Map<string, string>();
  if (!viewers.split(",").some((id) => id.trim() === userId && id.trim())) return endpoints;
  let input;
  try { input = JSON.parse(config); } catch { return endpoints; }
  if (!input || typeof input !== "object" || Array.isArray(input)) return endpoints;
  for (const [id, value] of Object.entries(input)) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || typeof value !== "string") continue;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || !/^[a-z0-9-]+-6081\.on\.boat\.dev$/.test(url.hostname)
          || url.port || url.username || url.password || url.pathname !== "/" || !url.searchParams.get("_token")) continue;
      const stream = new URL("wss://" + url.hostname + "/websockify");
      stream.searchParams.set("_token", url.searchParams.get("_token")!);
      endpoints.set(id, stream.href);
    } catch { /* Skip malformed individual entries. */ }
  }
  return endpoints;
}
