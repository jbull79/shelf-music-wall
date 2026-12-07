/** A route's `:id` as a positive integer, or null for anything else ("0", "-1", "1.5", "abc"). */
export const positiveId = (raw: string): number | null => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};
