export type SectionBlock = {
  id?: string;
  type: string;
  props?: unknown;
  children?: readonly SectionBlock[];
};

type SectionRange<T> = {
  siblings: readonly T[];
  parentId: string | null;
  start: number;
  end: number;
  previous: number | null;
  next: number | null;
};

function rank(block: SectionBlock) {
  if (block.type !== "heading") return Infinity;
  const props = block.props;
  const level = props && typeof props === "object" && "level" in props ? props.level : 1;
  return typeof level === "number" && level > 0 ? level : 1;
}

export function sectionRange<T extends SectionBlock>(
  siblings: readonly T[], headingId: string, parentId: string | null = null,
): SectionRange<T> | null {
  const start = siblings.findIndex(block => block.id === headingId);
  if (start < 0) {
    for (const block of siblings) {
      if (block.children?.length) {
        const nested = sectionRange(block.children as readonly T[], headingId, block.id ?? null);
        if (nested) return nested;
      }
    }
    return null;
  }
  if (siblings[start].type !== "heading") return null;
  const level = rank(siblings[start]);
  let end = start + 1;
  while (end < siblings.length && rank(siblings[end]) > level) end++;
  let prior = start - 1;
  while (prior >= 0 && rank(siblings[prior]) > level) prior--;
  return {
    siblings, start, end, parentId,
    previous: prior >= 0 && rank(siblings[prior]) === level ? prior : null,
    next: end < siblings.length && rank(siblings[end]) === level ? end : null,
  };
}
