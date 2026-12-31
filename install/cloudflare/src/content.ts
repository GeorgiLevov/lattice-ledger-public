const EMPTY_PARAGRAPH = { type: "paragraph" as const, content: "" };
export const EMPTY_CONTENT = [EMPTY_PARAGRAPH];

export const KNOWN_BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "toggleListItem",
  "quote",
  "codeBlock",
  "divider",
  "table",
  "image",
  "video",
  "audio",
  "file",
  "callout",
  "columnList",
  "column",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidInlineContent(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  return value.every((node) => {
    if (typeof node === "string") return true;
    if (!isPlainObject(node) || typeof node.type !== "string") return false;
    if (node.type === "text") return typeof node.text === "string";
    if (node.type === "link") {
      return typeof node.href === "string" && isValidInlineContent(node.content ?? []);
    }
    if (node.type === "pageLink") return node.props === undefined || isPlainObject(node.props);
    return false;
  });
}

function isValidTableContent(value: unknown): boolean {
  if (!isPlainObject(value) || !Array.isArray(value.rows)) return false;
  return value.rows.every((row) => {
    if (!isPlainObject(row) || !Array.isArray(row.cells)) return false;
    return row.cells.every((cell) => {
      if (Array.isArray(cell) || typeof cell === "string") return isValidInlineContent(cell);
      if (!isPlainObject(cell)) return false;
      if (cell.type === "tableCell") return cell.content === undefined || isValidInlineContent(cell.content);
      return isValidInlineContent([cell]);
    });
  });
}

export function isValidBlock(value: unknown, parentType?: string): boolean {
  if (!isPlainObject(value) || typeof value.type !== "string" || !KNOWN_BLOCK_TYPES.has(value.type)) {
    return false;
  }
  if (parentType === "columnList" && value.type !== "column") return false;
  if (parentType === "column" && (value.type === "columnList" || value.type === "column")) return false;
  if (value.id !== undefined && typeof value.id !== "string") return false;
  if (value.props !== undefined && !isPlainObject(value.props)) return false;
  if (value.children !== undefined) {
    if (!Array.isArray(value.children) || !value.children.every((child) => isValidBlock(child, value.type as string))) {
      return false;
    }
  }
  if (value.type === "columnList") {
    return Array.isArray(value.children) && value.children.length >= 2 && value.children.every((child) => isValidBlock(child, "columnList"));
  }
  if (value.type === "table") return isValidTableContent(value.content);
  if (value.type === "column") {
    return value.children === undefined || (Array.isArray(value.children) && value.children.every((child) => isValidBlock(child, "column")));
  }
  if (value.content === undefined || value.content === null) return true;
  if (typeof value.content === "string") return true;
  if (Array.isArray(value.content)) return isValidInlineContent(value.content);
  return false;
}

export function sanitizeEditorContent(content: unknown): unknown[] {
  if (!Array.isArray(content) || content.length === 0) return EMPTY_CONTENT;
  const cleaned = content.filter((block) => isValidBlock(block));
  return cleaned.length ? cleaned : EMPTY_CONTENT;
}

export function safeInitialContent(content: unknown) {
  if (!Array.isArray(content) || content.length === 0) return EMPTY_CONTENT;
  if (!content.every((block) => isValidBlock(block))) return sanitizeEditorContent(content);
  return content;
}
