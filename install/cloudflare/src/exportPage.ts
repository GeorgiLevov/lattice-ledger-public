import { FOLDER_ICONS } from "./folderIcons";

export type ExportPage = {
  id: string;
  title: string;
  content: unknown[];
  coverUrl?: string | null;
  links?: readonly { id: string; title: string }[];
};

type Fields = Record<string, unknown>;
export type Part = { text: string; href?: string; marks?: Fields };
type Cell = { parts: Part[]; colspan: number; rowspan: number };
type Content =
  | { kind: "text"; parts: Part[]; level?: number; prefix?: string; quote?: boolean }
  | { kind: "code"; text: string; language: string }
  | { kind: "rule" }
  | { kind: "table"; rows: Cell[][]; headers: number }
  | { kind: "media"; href?: string; name: string; image: boolean; local: boolean };

export type ExportBlock = Content & { children: ExportBlock[]; marker?: string };
export type Snapshot = { title: string; blocks: ExportBlock[]; warnings: string[] };

function fields(value: unknown): Fields {
  return value && typeof value === "object" ? value as Fields : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function count(value: unknown, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? Math.min(max, value) : 1;
}

export function safeFilename(title: string) {
  const clean = title.replace(/[<>:"/\\|?*]/g, "-");
  let name = "";
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const char of clean) {
    if (char.charCodeAt(0) < 32) continue;
    bytes += encoder.encode(char).length;
    if (bytes > 239) break;
    name += char;
  }
  name = name.trim().replace(/[. ]+$/, "") || "Untitled";
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name)) name = "_" + name;
  return name;
}

function absolute(value: unknown, origin: string) {
  const url = text(value).trim();
  if (!url) return;
  let parsed: URL;
  try { parsed = new URL(url, origin); } catch { return; }
  if (parsed.username || parsed.password || !["https:", "http:", "mailto:", "tel:"].includes(parsed.protocol)) return;
  return parsed.href.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("|", "%7C");
}

// Project the captured page once so both formats use the same labels, links and block order.
export function exportSnapshot(page: ExportPage, origin: string): Snapshot {
  const title = page.title.trim() || "Untitled";
  const labels = new Map(page.links?.map(link => [link.id, link.title]));
  labels.set(page.id, title);
  const warnings = new Set<string>();

  function parts(value: unknown): Part[] {
    if (typeof value === "string") return [{ text: value }];
    if (Array.isArray(value)) return value.flatMap(parts);
    const node = fields(value);
    if (node.type === "pageLink") {
      const props = fields(node.props);
      const id = text(props.documentId);
      const name = (props.labelMode === "auto" && labels.get(id)) || text(props.title) || "Untitled";
      const href = /^[\w-]+$/.test(id) ? absolute("/d/" + id, origin) : undefined;
      if (!href) warnings.add("Some page references could only be exported as text.");
      return [{ text: name, href }];
    }
    if (node.type === "link") {
      const href = absolute(node.href, origin);
      if (!href) warnings.add("Some links have unsupported addresses. Only their labels will appear.");
      return parts(node.content).map(part => ({ ...part, href }));
    }
    if (node.type === "text") return [{ text: text(node.text), marks: fields(node.styles) }];
    if (value != null) warnings.add("Some formatting is unsupported. Check the exported text.");
    return node.content ? parts(node.content) : [];
  }

  function content(block: Fields, props: Fields): Content {
    switch (block.type) {
      case "divider": return { kind: "rule" };
      case "heading": return { kind: "text", level: count(props.level, 6), parts: parts(block.content) };
      case "quote": return { kind: "text", quote: true, parts: parts(block.content) };
      case "callout": {
        const tone = text(props.tone) || "tip";
        const icon = FOLDER_ICONS.find(i => i.id === props.emoji)?.label ?? text(props.emoji);
        const prefix = tone === "plain" ? icon : (icon + " " + tone[0].toUpperCase() + tone.slice(1)).trim();
        return { kind: "text", quote: true, prefix, parts: parts(block.content) };
      }
      case "codeBlock": return {
        kind: "code", language: text(props.language).replace(/[^a-z0-9+#.-]/gi, ""),
        text: parts(block.content).map(part => part.text).join(""),
      };
      case "table": {
        const table = fields(block.content);
        const rows = list(table.rows).map(row => list(fields(row).cells).map(cell => {
          const data = fields(cell);
          const style = fields(data.props);
          const colspan = count(style.colspan, 100);
          const rowspan = count(style.rowspan, 100);
          if (colspan > 1 || rowspan > 1) warnings.add("Markdown flattens merged table cells.");
          return { parts: parts(data.type === "tableCell" ? data.content : cell), colspan, rowspan };
        }));
        return { kind: "table", rows, headers: table.headerRows === 0 ? 0 : count(table.headerRows, rows.length) };
      }
      case "file": case "image": case "video": case "audio": {
        const href = absolute(props.url, origin);
        if (!href) warnings.add("Unfinished or unavailable attachments will appear as labels. Reopen Export after uploading.");
        const local = !!href && href.startsWith(origin + "/files/");
        return { kind: "media", href, local, image: block.type === "image",
          name: text(props.caption) || text(props.name) || block.type };
      }
      case "toggleListItem": return { kind: "text", parts: parts(block.content).map(part =>
        ({ ...part, marks: { ...part.marks, bold: true } })) };
      case "paragraph": case "bulletListItem": case "checkListItem": case "numberedListItem":
        return { kind: "text", parts: parts(block.content) };
      default:
        warnings.add("This page includes unsupported blocks. Some content may only appear as text.");
        return { kind: "text", parts: parts(block.content) };
    }
  }

  function blocks(nodes: unknown[]): ExportBlock[] {
    let number = 0;
    return nodes.flatMap((raw): ExportBlock[] => {
      const block = fields(raw);
      const props = fields(block.props);
      const children = blocks(list(block.children));
      if (block.type === "numberedListItem") number = props.start ? count(props.start, 1e6) : number + 1;
      else number = 0;
      if (block.type === "columnList" || block.type === "column") return children;
      const marker = number ? number + "." : block.type === "checkListItem" ? (props.checked ? "- [x]" : "- [ ]")
        : block.type === "bulletListItem" || block.type === "toggleListItem" ? "-" : undefined;
      return [{ ...content(block, props), children, marker }];
    });
  }

  const result = blocks(page.content);
  if (page.coverUrl) result.unshift({ ...content({ type: "image" }, { url: page.coverUrl, name: "Cover" }), children: [] });
  return { title, blocks: result, warnings: [...warnings] };
}

function literal(value: string) {
  return value.replace(/([\\`*_{}[\]<>|~#])/g, "\\$1")
    .replace(/^(?=[+-]\s|---|===)/gm, "\\").replace(/^(\d+)([.)])(?=\s)/gm, "$1\\$2");
}

function ticks(value: string, floor: number) {
  let width = floor;
  for (const fence of value.matchAll(/`+/g)) width = Math.max(width, fence[0].length + 1);
  return "`".repeat(width);
}

function inline(parts: Part[]) {
  return parts.map(({ text, marks, href }) => {
    let value = literal(text);
    if (marks?.code) {
      const fence = ticks(text, 1);
      const gap = /^`|`$/.test(text) ? " " : "";
      value = fence + gap + text + gap + fence;
    }
    if (marks?.bold) value = "**" + value + "**";
    if (marks?.italic) value = "*" + value + "*";
    if (marks?.strike || marks?.strikethrough) value = "~~" + value + "~~";
    if (marks?.underline) value = "<u>" + value + "</u>";
    return href ? "[" + value + "](" + href + ")" : value;
  }).join("");
}

function body(block: ExportBlock): string {
  switch (block.kind) {
    case "text": {
      const value = inline(block.parts);
      if (block.level) return "#".repeat(block.level) + " " + value;
      if (block.quote) return (block.prefix ? "> **" + literal(block.prefix) + "**\n" : "") + value.replace(/^/gm, "> ");
      return value;
    }
    case "code": {
      const fence = ticks(block.text, 3);
      return fence + block.language + "\n" + block.text + "\n" + fence;
    }
    case "media": {
      const name = literal(block.name);
      if (!block.href) return name + " (unavailable)";
      return "[" + name + "](" + block.href + ")" + (block.local ? " (sign-in required)" : "");
    }
    case "rule": return "---";
    case "table": {
      const rows = block.rows.map(row => row.flatMap(cell =>
        [inline(cell.parts).replaceAll("\n", "<br>"), ...Array<string>(cell.colspan - 1).fill("")]));
      const width = rows.reduce((n, cells) => Math.max(n, cells.length), 0);
      if (!width) return "";
      if (!block.headers) rows.unshift([]);
      rows.splice(1, 0, Array<string>(width).fill("---"));
      return rows.map(cells => "| " + cells.concat(Array<string>(width - cells.length).fill("")).join(" | ") + " |").join("\n");
    }
  }
}

function markdownBlocks(blocks: ExportBlock[]): string {
  let result = "";
  let inList = false;
  for (const block of blocks) {
    let line = body(block);
    const nested = markdownBlocks(block.children);
    if (block.marker) {
      const indent = " ".repeat(block.marker.split(" ")[0].length + 1);
      line = block.marker + " " + line.replaceAll("\n", "\n" + indent);
      if (nested) line += "\n" + nested.replace(/^/gm, indent);
    } else if (nested) line += "\n\n" + nested;
    if (!line) continue;
    if (result) result += inList && block.marker ? "\n" : "\n\n";
    result += line;
    inList = !!block.marker;
  }
  return result;
}

export function markdown(snapshot: Snapshot) {
  const body = markdownBlocks(snapshot.blocks);
  return "# " + literal(snapshot.title) + (body ? "\n\n" + body : "") + "\n";
}
