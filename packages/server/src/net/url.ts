/**
 * True for an absolute `http:` or `https:` URL, false for anything else -- including text that
 * does not parse as a URL at all. Everything that takes a URL from a stranger (a directory, a
 * feed, a text box) checks it with this before it is stored or fetched: `file:`, `data:` and
 * `javascript:` are never something we want to hand on.
 */
export function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
