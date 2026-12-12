// Work-proof links come from anyone on the public campaign page and are shown
// to the campaign owner, so they are untrusted input. Only plain https URLs
// are accepted; javascript:, data:, credentials in the URL and raw IPs are
// refused, and the owner is always shown the real (punycode) hostname.

export const MAX_LINK_LENGTH = 2048;

export type LinkCheck = { ok: true; url: URL } | { ok: false; error: string };

export function checkLink(raw: string): LinkCheck {
  const s = raw.trim();
  if (s === "") return { ok: false, error: "Paste the link to your post or clip" };
  if (s.length > MAX_LINK_LENGTH) return { ok: false, error: "Link is too long" };
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return { ok: false, error: "That isn't a valid link" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "Only https:// links are accepted" };
  if (url.username || url.password) return { ok: false, error: "Links can't contain a username or password" };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname) || url.hostname.startsWith("[")) {
    return { ok: false, error: "Use the post's public link, not an IP address" };
  }
  if (!url.hostname.includes(".")) return { ok: false, error: "That isn't a public website" };
  return { ok: true, url };
}

/** Hostname as the browser will resolve it (punycode exposes look-alike domains). */
export const linkHost = (raw: string) => {
  try {
    return new URL(raw).hostname;
  } catch {
    return "invalid link";
  }
};

const KNOWN: Record<string, string> = {
  "youtube.com": "YouTube",
  "youtu.be": "YouTube",
  "tiktok.com": "TikTok",
  "x.com": "X",
  "twitter.com": "X",
  "twitch.tv": "Twitch",
  "instagram.com": "Instagram",
};

export function platformOf(raw: string): string | null {
  const host = linkHost(raw).replace(/^www\.|^m\./, "");
  for (const [domain, name] of Object.entries(KNOWN)) {
    if (host === domain || host.endsWith("." + domain)) return name;
  }
  return null;
}
