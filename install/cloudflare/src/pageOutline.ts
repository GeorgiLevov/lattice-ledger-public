import type { DocumentLink } from "./types";

export type Heading = { id: string; label: string; level: number; path: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function distinctLinks(list: DocumentLink[], self: string) {
  const links = new Map(list.map(item => [item.id, item]));
  links.delete(self);
  return [...links.values()].sort((a,b) =>
    a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id, "en"));
}

export function pageOutline(content: unknown[], self: string, known: DocumentLink[], origin: string) {
  const titles = new Map(known.map(item => [item.id, item]));
  const outgoing: DocumentLink[] = [];
  const headings: Heading[] = [];
  const parents: Heading[] = [];
  function link(id: string, label: string) {
    if (id && id !== self) outgoing.push(titles.get(id) ?? { id, title: label || "Untitled", icon: null });
  }
  function read(node: unknown): string {
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map(read).join("");
    if (!record(node)) return "";
    if (typeof node.text === "string") return node.text;
    if (node.type === "pageLink" && record(node.props)) {
      const id = String(node.props.documentId ?? "");
      const title = String(node.props.title || "Untitled");
      link(id, title);
      return node.props.labelMode === "auto" ? titles.get(id)?.title ?? title : title;
    }
    const label = read(node.content ?? node.cells ?? node.rows);
    if (node.type === "link" && typeof node.href === "string") {
      try {
        const url = new URL(node.href, origin);
        const id = url.pathname.match(/^\/d\/([^/]+)$/)?.[1];
        if (id && url.origin === origin) link(decodeURIComponent(id), label);
      } catch { /* Invalid imported URLs are plain text. */ }
    }
    return label;
  }
  function visit(blocks: unknown[]) {
    for (const block of blocks) {
      if (!record(block)) continue;
      const label = read(block.content).trim();
      if (block.type === "heading" && typeof block.id === "string") {
        const level = record(block.props) && typeof block.props.level === "number" ? block.props.level : 1;
        while (parents.length && parents[parents.length - 1].level >= level) parents.pop();
        const heading = { id: block.id, label: label || "Untitled heading", level, path: parents.map(item => item.label).join(" / ") };
        headings.push(heading);
        parents.push(heading);
      }
      if (Array.isArray(block.children)) visit(block.children);
    }
  }
  visit(content);
  const counts = new Map<string, number>();
  for (const heading of headings) counts.set(heading.label, (counts.get(heading.label) ?? 0) + 1);
  return {
    headings: headings.map((h, i) => ({ ...h, path: counts.get(h.label)! > 1 ? [h.path, "#" + (i+1)].filter(Boolean).join(" · ") : "" })),
    links: distinctLinks(outgoing, self),
  };
}
