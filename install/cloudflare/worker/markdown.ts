import { calloutColor, isSingleIcon } from "../src/callout";
import { isFolderIconId } from "./folderIcons";
import type { Block } from "./types";

type Inline =
  | { type: "text"; text: string; styles: Record<string, boolean | string> }
  | { type: "link"; href: string; content: Inline[] }
  | { type: "pageLink"; props: { documentId: string; title: string } };

const PAGE_ID_RE = /^[0-9a-f-]{36}$/i;
const PAGE_HREF_RE = /(?:^|\/)d\/([0-9a-f-]{36})(?:[/?#]|$)/i;

function uid(): string {
  return crypto.randomUUID();
}

function textNode(text: string, styles: Record<string, boolean | string> = {}): Inline {
  return { type: "text", text, styles };
}

function pageIdFromHref(href: string): string | null {
  const match = href.trim().match(PAGE_HREF_RE);
  return match ? match[1] : null;
}

function inlinePlainText(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text") return node.text;
      if (node.type === "link") return inlinePlainText(node.content);
      return node.props.title;
    })
    .join("");
}

export function parseInline(source: string): Inline[] {
  const nodes: Inline[] = [];
  let i = 0;
  let buffer = "";

  const flush = () => {
    if (buffer) {
      nodes.push(textNode(buffer));
      buffer = "";
    }
  };

  while (i < source.length) {
    if (source.startsWith("**", i) || source.startsWith("__", i)) {
      const mark = source.slice(i, i + 2);
      const end = source.indexOf(mark, i + 2);
      if (end !== -1) {
        flush();
        nodes.push(...wrapStyles(parseInline(source.slice(i + 2, end)), { bold: true }));
        i = end + 2;
        continue;
      }
    }
    if (source.startsWith("~~", i)) {
      const end = source.indexOf("~~", i + 2);
      if (end !== -1) {
        flush();
        nodes.push(...wrapStyles(parseInline(source.slice(i + 2, end)), { strike: true }));
        i = end + 2;
        continue;
      }
    }
    if ((source[i] === "*" || source[i] === "_") && source[i + 1] !== source[i]) {
      const mark = source[i];
      const end = source.indexOf(mark, i + 1);
      if (end !== -1) {
        flush();
        nodes.push(...wrapStyles(parseInline(source.slice(i + 1, end)), { italic: true }));
        i = end + 1;
        continue;
      }
    }
    if (source[i] === "`") {
      const end = source.indexOf("`", i + 1);
      if (end !== -1) {
        flush();
        nodes.push(textNode(source.slice(i + 1, end), { code: true }));
        i = end + 1;
        continue;
      }
    }
    if (source[i] === "[") {
      const close = source.indexOf("]", i + 1);
      if (close !== -1 && source[close + 1] === "(") {
        const hrefEnd = source.indexOf(")", close + 2);
        if (hrefEnd !== -1) {
          flush();
          const href = source.slice(close + 2, hrefEnd);
          const content = parseInline(source.slice(i + 1, close));
          const documentId = pageIdFromHref(href);
          if (documentId) {
            nodes.push({
              type: "pageLink",
              props: { documentId, title: inlinePlainText(content) || "Untitled" },
            });
          } else {
            nodes.push({
              type: "link",
              href,
              content,
            });
          }
          i = hrefEnd + 1;
          continue;
        }
      }
    }
    buffer += source[i];
    i += 1;
  }
  flush();
  return nodes.length ? nodes : [textNode("")];
}

function wrapStyles(nodes: Inline[], styles: Record<string, boolean>): Inline[] {
  return nodes.map((node) => {
    if (node.type === "text") {
      return { ...node, styles: { ...node.styles, ...styles } };
    }
    if (node.type === "link") {
      return { ...node, content: wrapStyles(node.content, styles) };
    }
    return node;
  });
}

function paragraph(text: string): Block {
  return { id: uid(), type: "paragraph", props: {}, content: parseInline(text), children: [] };
}

const CALLOUT_TONES: Record<string, { tone: string; emoji: string }> = {
  "💡": { tone: "tip", emoji: "💡" },
  "ℹ️": { tone: "info", emoji: "ℹ️" },
  "⚠": { tone: "warning", emoji: "⚠️" },
  "⚠️": { tone: "warning", emoji: "⚠️" },
  "✅": { tone: "success", emoji: "✅" },
};

function fenceOpen(line: string): { kind: string; meta: string } | null {
  const match = line.trim().match(/^:::([A-Za-z]+)(?:\s+(.*))?$/);
  if (!match) return null;
  return { kind: match[1].toLowerCase(), meta: (match[2] || "").trim() };
}

function readFence(lines: string[], start: number): { kind: string; meta: string; body: string[]; next: number } | null {
  const open = fenceOpen(lines[start]);
  if (!open) return null;
  const body: string[] = [];
  let depth = 1;
  let i = start + 1;
  while (i < lines.length) {
    if (fenceOpen(lines[i])) depth += 1;
    else if (lines[i].trim() === ":::") {
      depth -= 1;
      if (depth === 0) return { kind: open.kind, meta: open.meta, body, next: i + 1 };
    }
    body.push(lines[i]);
    i += 1;
  }
  return { kind: open.kind, meta: open.meta, body, next: i };
}

function parseCalloutMeta(meta: string) {
  let tone: string | undefined;
  let emoji = "💡";
  let backgroundColor;
  for (const part of meta.split(/\s+/).filter(Boolean)) {
    if (part === "plain" || part === "tip" || part === "info" || part === "warning" || part === "success") tone = part;
    else if (part.startsWith("bg=")) backgroundColor = calloutColor(part.slice(3));
    else if (isFolderIconId(part) || isSingleIcon(part)) emoji = part;
  }
  const preset = CALLOUT_TONES[emoji];
  return { tone: tone ?? preset?.tone ?? "tip", emoji: preset?.emoji ?? emoji, ...(backgroundColor && { backgroundColor }) };
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = readFence(lines, i);
    if (fence) {
      if (fence.kind === "callout") {
        const meta = parseCalloutMeta(fence.meta);
        const inner = parseLines(fence.body);
        const first = inner[0];
        blocks.push({
          id: uid(),
          type: "callout",
          props: meta,
          content: first?.type === "paragraph" ? first.content : parseInline(fence.body.join(" ").trim()),
          children: first?.type === "paragraph" ? inner.slice(1) : inner,
        });
      } else if (fence.kind === "toggle") {
        const inner = parseLines(fence.body);
        blocks.push({
          id: uid(),
          type: "toggleListItem",
          props: {},
          content: parseInline(fence.meta || "Toggle"),
          children: inner,
        });
      } else if (fence.kind === "columns") {
        const columns: Block[] = [];
        let cursor = 0;
        while (cursor < fence.body.length) {
          if (!fence.body[cursor].trim()) {
            cursor += 1;
            continue;
          }
          const column = readFence(fence.body, cursor);
          if (column?.kind === "column") {
            columns.push({
              id: uid(),
              type: "column",
              props: {},
              children: parseLines(column.body),
            });
            cursor = column.next;
            continue;
          }
          cursor += 1;
        }
        while (columns.length < 2) {
          columns.push({
            id: uid(),
            type: "column",
            props: {},
            children: [paragraph("")],
          });
        }
        blocks.push({ id: uid(), type: "columnList", props: {}, children: columns });
      } else {
        blocks.push(...parseLines(fence.body));
      }
      i = fence.next;
      continue;
    }

    const legacyCallout = line.match(/^>\s+(\p{Extended_Pictographic}\uFE0F?)\s+(.*)$/u);
    if (legacyCallout && CALLOUT_TONES[legacyCallout[1]]) {
      const meta = CALLOUT_TONES[legacyCallout[1]];
      const quote: string[] = [legacyCallout[2]];
      i += 1;
      while (i < lines.length && lines[i].startsWith("> ")) {
        quote.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push({
        id: uid(),
        type: "callout",
        props: { tone: meta.tone, emoji: meta.emoji },
        content: parseInline(quote.join(" ")),
        children: [],
      });
      continue;
    }

    const codeFence = line.match(/^```([\w+-]*)\s*$/);
    if (codeFence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        id: uid(),
        type: "codeBlock",
        props: { language: codeFence[1] || "text" },
        content: [textNode(body.join("\n"))],
        children: [],
      });
      continue;
    }

    if (/^---+$/.test(line.trim()) || /^\*\*\*+$/.test(line.trim())) {
      blocks.push({ id: uid(), type: "divider", props: {}, children: [] });
      i += 1;
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      blocks.push({
        id: uid(),
        type: "heading",
        props: { level: heading[1].length },
        content: parseInline(heading[2]),
        children: [],
      });
      i += 1;
      continue;
    }

    if (line.startsWith("> ")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith("> ")) {
        quote.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push({
        id: uid(),
        type: "quote",
        props: {},
        content: parseInline(quote.join(" ")),
        children: [],
      });
      continue;
    }

    const image = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (image) {
      blocks.push({
        id: uid(),
        type: "image",
        props: { url: image[2], caption: image[1], name: image[1] },
        children: [],
      });
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const table = readTable(lines, i);
      blocks.push(table.block);
      i = table.next;
      continue;
    }

    const bullet = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (bullet) {
      const items: Block[] = [];
      const ordered = /^\d+\./.test(bullet[2]);
      const checklist = /^\[( |x|X)\]\s+/.test(bullet[3]);
      while (i < lines.length) {
        const item = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!item) break;
        const itemOrdered = /^\d+\./.test(item[2]);
        if (itemOrdered !== ordered) break;
        let text = item[3];
        let checked = false;
        const check = text.match(/^\[( |x|X)\]\s+(.*)$/);
        if (checklist && check) {
          checked = check[1].toLowerCase() === "x";
          text = check[2];
        }
        items.push({
          id: uid(),
          type: checklist ? "checkListItem" : ordered ? "numberedListItem" : "bulletListItem",
          props: checklist ? { checked } : {},
          content: parseInline(text),
          children: [],
        });
        i += 1;
      }
      blocks.push(...items);
      continue;
    }

    const para: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(paragraph(para.join(" ")));
  }

  return blocks;
}

export function markdownToBlocks(markdown: string): Block[] {
  const blocks = parseLines(markdown.replace(/\r\n/g, "\n").split("\n"));
  return blocks.length ? blocks : [paragraph("")];
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    /^```/.test(line) ||
    /^:::/.test(line.trim()) ||
    /^(#{1,3})\s+/.test(line) ||
    line.startsWith("> ") ||
    /^(\s*)([-*+]|\d+\.)\s+/.test(line) ||
    /^---+$/.test(line.trim()) ||
    isTableStart(lines, index) ||
    /^!\[[^\]]*\]\([^)]+\)\s*$/.test(line)
  );
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  return lines[index].includes("|") && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[index + 1]);
}

function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function readTable(lines: string[], start: number): { block: Block; next: number } {
  const header = splitCells(lines[start]);
  let i = start + 2;
  const rows = [header];
  while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
    rows.push(splitCells(lines[i]));
    i += 1;
  }
  const width = Math.max(...rows.map((row) => row.length));
  return {
    next: i,
    block: {
      id: uid(),
      type: "table",
      props: {},
      content: {
        type: "tableContent",
        rows: rows.map((row) => ({
          cells: Array.from({ length: width }, (_, index) => parseInline(row[index] || "")),
        })),
      },
      children: [],
    },
  };
}

function isTableCell(value: unknown): value is { type: "tableCell"; content?: unknown } {
  return !!value && typeof value === "object" && (value as { type?: unknown }).type === "tableCell";
}

function inlineToMarkdown(content: unknown): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (isTableCell(content)) return inlineToMarkdown(content.content);
  if (!Array.isArray(content)) return "";
  return content
    .map((node) => {
      if (!node || typeof node !== "object") return "";
      const item = node as {
        type?: string;
        text?: string;
        href?: string;
        content?: unknown;
        props?: Record<string, unknown>;
        styles?: Record<string, unknown>;
      };
      if (item.type === "pageLink") {
        const title = String(item.props?.title || "Untitled");
        const documentId = String(item.props?.documentId || "");
        return `[${title}](/d/${documentId})`;
      }
      if (item.type === "link") {
        return `[${inlineToMarkdown(item.content)}](${item.href || ""})`;
      }
      if (item.type === "tableCell") {
        return inlineToMarkdown(item.content);
      }
      let text = item.text || "";
      const styles = item.styles || {};
      if (styles.code) text = `\`${text}\``;
      if (styles.strike || styles.strikethrough) text = `~~${text}~~`;
      if (styles.bold) text = `**${text}**`;
      if (styles.italic) text = `*${text}*`;
      return text;
    })
    .join("");
}

export function blocksToMarkdown(blocks: Block[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      const level = Number(block.props?.level || 1);
      lines.push(`${"#".repeat(Math.min(Math.max(level, 1), 3))} ${inlineToMarkdown(block.content)}`);
    } else if (block.type === "bulletListItem") {
      lines.push(`- ${inlineToMarkdown(block.content)}`);
    } else if (block.type === "numberedListItem") {
      lines.push(`1. ${inlineToMarkdown(block.content)}`);
    } else if (block.type === "checkListItem") {
      const checked = block.props?.checked ? "x" : " ";
      lines.push(`- [${checked}] ${inlineToMarkdown(block.content)}`);
    } else if (block.type === "toggleListItem") {
      lines.push(`:::toggle ${inlineToMarkdown(block.content)}`.trimEnd());
      if (block.children?.length) lines.push(blocksToMarkdown(block.children).trimEnd());
      lines.push(":::");
      continue;
    } else if (block.type === "quote") {
      lines.push(`> ${inlineToMarkdown(block.content)}`);
    } else if (block.type === "callout") {
      const emoji = typeof block.props?.emoji === "string" ? block.props.emoji.trim() : "💡";
      const tone = typeof block.props?.tone === "string" ? block.props.tone.trim() : "tip";
      const body = inlineToMarkdown(block.content);
      const color = calloutColor(block.props?.backgroundColor);
      lines.push(`:::callout ${tone} ${emoji}${color ? " bg=" + color : ""}`.trimEnd());
      if (body) lines.push(body);
      if (block.children?.length) lines.push(blocksToMarkdown(block.children).trimEnd());
      lines.push(":::");
      continue;
    } else if (block.type === "columnList") {
      lines.push(":::columns");
      for (const column of block.children || []) {
        lines.push(":::column");
        if (column.children?.length) lines.push(blocksToMarkdown(column.children).trimEnd());
        lines.push(":::");
      }
      lines.push(":::");
      continue;
    } else if (block.type === "column") {
      if (block.children?.length) lines.push(blocksToMarkdown(block.children).trimEnd());
      continue;
    } else if (block.type === "codeBlock") {
      const language = String(block.props?.language || "");
      lines.push(`\`\`\`${language}`);
      lines.push(inlineToMarkdown(block.content));
      lines.push("```");
    } else if (block.type === "divider") {
      lines.push("---");
    } else if (block.type === "image") {
      const caption = String(block.props?.caption || block.props?.name || "");
      lines.push(`![${caption}](${String(block.props?.url || "")})`);
    } else if (block.type === "table") {
      const table = block.content as { rows?: { cells?: unknown[] }[] } | undefined;
      const rows = table?.rows || [];
      if (rows.length) {
        const rendered = rows.map((row) => `| ${(row.cells || []).map((cell) => inlineToMarkdown(cell)).join(" | ")} |`);
        lines.push(rendered[0]);
        lines.push(`| ${((rows[0].cells || []) as unknown[]).map(() => "---").join(" | ")} |`);
        lines.push(...rendered.slice(1));
      }
    } else {
      lines.push(inlineToMarkdown(block.content));
    }
    if (block.children?.length) {
      lines.push(blocksToMarkdown(block.children));
    }
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

export function blocksToPlainText(blocks: Block[]): string {
  return blocksToMarkdown(blocks)
    .replace(/[#>*`\[\]()!-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function walkBlocks(blocks: Block[], visit: (block: Block) => void) {
  for (const block of blocks) {
    visit(block);
    if (block.children?.length) walkBlocks(block.children, visit);
  }
}

export function markdownNeedsRichRepair(blocks: Block[], markdown: string): boolean {
  let needsCallout = false;
  let needsToggle = false;
  let needsColumns = false;
  walkBlocks(blocks, (block) => {
    if (block.type === "callout") needsCallout = true;
    if (block.type === "toggleListItem") needsToggle = true;
    if (block.type === "columnList") needsColumns = true;
  });
  return (
    (needsCallout && !markdown.includes(":::callout")) ||
    (needsToggle && !markdown.includes(":::toggle")) ||
    (needsColumns && !markdown.includes(":::columns"))
  );
}

export function extractDocumentLinks(blocks: Block[], markdown: string): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (!value) return;
    if (typeof value === "string") {
      for (const match of value.matchAll(/\/d\/([0-9a-f-]{36})/gi)) ids.add(match[1]);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (record.type === "pageLink" && record.props && typeof record.props === "object") {
        const documentId = (record.props as Record<string, unknown>).documentId;
        if (typeof documentId === "string" && PAGE_ID_RE.test(documentId)) ids.add(documentId);
      }
      if (typeof record.href === "string") visit(record.href);
      if (record.content) visit(record.content);
      if (record.children) visit(record.children);
      if (record.rows) visit(record.rows);
      if (record.cells) visit(record.cells);
    }
  };
  visit(blocks);
  visit(markdown);
  return [...ids];
}

export function isValidBlockArray(value: unknown): value is Block[] {
  return (
    Array.isArray(value) &&
    value.every((item) => !!item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string")
  );
}

const KNOWN_BLOCK_TYPES = new Set([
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

function sanitizeInline(content: unknown): unknown {
  if (typeof content === "string" || content == null) return content ?? [];
  if (!Array.isArray(content)) return [];
  return content.filter((node) => {
    if (typeof node === "string") return true;
    if (!isPlainObject(node) || typeof node.type !== "string") return false;
    if (node.type === "text") return typeof node.text === "string";
    if (node.type === "link") return typeof node.href === "string";
    if (node.type === "pageLink") return true;
    return false;
  });
}

function sanitizeTableContent(content: unknown): unknown {
  if (!isPlainObject(content) || !Array.isArray(content.rows)) {
    return { type: "tableContent", rows: [{ cells: [[], []] }] };
  }
  return {
    type: "tableContent",
    rows: content.rows.map((row) => {
      const cells = isPlainObject(row) && Array.isArray(row.cells) ? row.cells : [];
      return {
        cells: cells.map((cell) => {
          if (Array.isArray(cell) || typeof cell === "string") return sanitizeInline(cell);
          if (isPlainObject(cell) && cell.type === "tableCell") {
            return { type: "tableCell", props: isPlainObject(cell.props) ? cell.props : {}, content: sanitizeInline(cell.content) };
          }
          return [];
        }),
      };
    }),
  };
}

export function sanitizeBlocks(value: unknown, parentType?: string): Block[] {
  if (!Array.isArray(value)) return [paragraph("")];
  const blocks: Block[] = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.type !== "string" || !KNOWN_BLOCK_TYPES.has(item.type)) continue;
    if (parentType === "columnList" && item.type !== "column") continue;
    if (parentType === "column" && (item.type === "column" || item.type === "columnList")) continue;
    const children = sanitizeBlocks(item.children ?? [], item.type);
    const block: Block = {
      id: typeof item.id === "string" && item.id ? item.id : uid(),
      type: item.type,
      props: isPlainObject(item.props) ? item.props : {},
      children: item.type === "columnList" || item.type === "column" || item.type === "toggleListItem" ? children : children.length ? children : [],
    };
    if (item.type === "table") block.content = sanitizeTableContent(item.content);
    else if (item.type === "columnList" || item.type === "column" || item.type === "divider") block.content = undefined;
    else block.content = sanitizeInline(item.content);
    if (item.type === "columnList") {
      const columns = (block.children || []).filter((child) => child.type === "column");
      while (columns.length < 2) {
        columns.push({ id: uid(), type: "column", props: {}, children: [paragraph("")] });
      }
      block.children = columns;
    }
    blocks.push(block);
  }
  return blocks.length ? blocks : parentType ? [] : [paragraph("")];
}

export function parseContentJson(raw: string): Block[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? sanitizeBlocks(parsed) : [];
  } catch {
    return [];
  }
}
