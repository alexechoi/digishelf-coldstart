import "server-only";

/** The public origin the browser or CLI used, even behind Boat's HTTPS proxy. */
export function publicOrigin(headers: Headers, fallbackUrl?: string): string {
  if (process.env.PUBLIC_SITE_URL) return process.env.PUBLIC_SITE_URL.replace(/\/$/, "");
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (host) {
    const local = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/.test(host);
    return `${proto ?? (local ? "http" : "https")}://${host}`;
  }
  return fallbackUrl ? new URL(fallbackUrl).origin : "http://localhost:3000";
}
