/**
 * The pairing nonce the phone must POST back, read from the URL fragment the QR carried.
 *
 * A fragment is never sent to a server, which is exactly why the nonce rides there. This only
 * accepts hex (the server mints hex), so a stray `#section` or a junk fragment yields null and the
 * pair page shows "no code" rather than POSTing rubbish.
 */
export function nonceFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  return /^[0-9a-f]+$/.test(raw) ? raw : null;
}

/** The six digits of a code typed from the wall, however it was spaced; null until there are six. */
export function codeFromInput(typed: string): string | null {
  const digits = typed.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * What Settings > Devices calls a newly paired device. The owner recognises "iPhone"; they do not
 * recognise a user-agent string. (An iPad asking for the desktop site reports itself as a Mac.)
 */
export function deviceName(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return "Windows PC";
  return "Paired device";
}
