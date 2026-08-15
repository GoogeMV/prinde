/**
 * Replay targets must be plain web URLs. This blocks the obvious SSRF
 * footguns (non-HTTP schemes, cloud metadata endpoints); a production
 * deployment on shared infrastructure would also resolve DNS and reject
 * private ranges before connecting.
 */
export function validateReplayTarget(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "targetUrl must be a valid absolute URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "targetUrl must use http or https";
  }
  const host = url.hostname;
  if (host === "169.254.169.254" || host === "metadata.google.internal") {
    return "targetUrl points at a cloud metadata endpoint";
  }
  return null;
}
