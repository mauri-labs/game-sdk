const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const BASE_TAG = /<base(?:\s|\/|>)/i;
const CREDITS_HREF = /href=(["'])\/credits\.html\1/g;

function safeDirectoryUrl(base) {
  if (typeof base !== "string" || !base.startsWith("https://"))
    throw new Error("base must be a safe absolute HTTPS directory URL");
  if (/[\s"'<>\\?#&]/.test(base))
    throw new Error("base must be a safe absolute HTTPS directory URL");

  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Error("base must be a safe absolute HTTPS directory URL");
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.hostname ||
    !url.pathname.endsWith("/")
  ) {
    throw new Error("base must be a safe absolute HTTPS directory URL");
  }

  let pathname;
  try {
    // URL normalizes dot segments, including percent-encoded ones, on parse.
    pathname = decodeURIComponent(base.slice("https://".length));
  } catch {
    throw new Error("base must be a safe absolute HTTPS directory URL");
  }
  if (pathname.split("/").some((part) => part === "." || part === ".."))
    throw new Error("base must be a safe absolute HTTPS directory URL");

  return url.href;
}

/**
 * Rewrite trusted packaged game index HTML for a versioned HTTPS CDN directory.
 * Keeps the page origin, injects <base href> at the start of <head>, and
 * turns href="/credits.html" into a relative credits.html link.
 *
 * @param {string} html
 * @param {string} base
 * @returns {string}
 */
export function cdnLauncher(html, base) {
  if (typeof html !== "string") throw new Error("html must be a string");
  const href = safeDirectoryUrl(base);
  const head = HEAD_OPEN.exec(html);
  if (!head) throw new Error("HTML is missing a head element");
  if (BASE_TAG.test(html)) throw new Error("HTML already contains a base element");

  const rewritten = html.replace(
    CREDITS_HREF,
    (_match, quote) => "href=" + quote + "credits.html" + quote,
  );
  const at = head.index + head[0].length;
  return (
    rewritten.slice(0, at) +
    '<base href="' +
    href +
    '">' +
    rewritten.slice(at)
  );
}
