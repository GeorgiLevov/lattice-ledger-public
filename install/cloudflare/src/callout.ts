export const CALLOUT_COLORS = ["gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;

export function calloutColor(value: unknown) {
  return CALLOUT_COLORS.find(color => color === value);
}

// Keep compound emoji (flags, skin tones, families) together as a single icon.
export function isSingleIcon(value: string) {
  if (!value || value.length > 64 || /[\s\p{Cc}]/u.test(value) || !/[^\p{C}\p{M}]/u.test(value)) return false;
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)).length === 1;
}
