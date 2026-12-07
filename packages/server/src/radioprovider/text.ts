/** Long enough for any real station name or track title; short enough that none can wreck a shelf. */
export const MAX_TEXT = 200;

/** A directory's free text, trimmed and capped. Anything blank or not a string is null. */
export const text = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const trimmed = v.trim().slice(0, MAX_TEXT);
  return trimmed === "" ? null : trimmed;
};
