import { blocksToMarkdown, blocksToPlainText } from "./markdown";
import { nowIso } from "./http";
import type { Block } from "./types";
import { welcomeGuideBlocks } from "./welcome";

function text(value: string, styles: Record<string, boolean> = {}) {
  return { type: "text" as const, text: value, styles };
}

function p(content: unknown): Block {
  return { id: crypto.randomUUID(), type: "paragraph", props: {}, content, children: [] };
}

function h(level: number, value: string): Block {
  return {
    id: crypto.randomUUID(),
    type: "heading",
    props: { level },
    content: [text(value)],
    children: [],
  };
}

function bullet(value: string): Block {
  return { id: crypto.randomUUID(), type: "bulletListItem", props: {}, content: [text(value)], children: [] };
}

function numbered(value: string): Block {
  return { id: crypto.randomUUID(), type: "numberedListItem", props: {}, content: [text(value)], children: [] };
}

function seededKey(userId: string): string {
  return `seeded:${userId}`;
}

export async function seedWorkspace(db: D1Database, userId: string): Promise<void> {
  const key = seededKey(userId);
  const seeded = await db.prepare(`SELECT value FROM meta WHERE key = ?`).bind(key).first<{ value: string }>();
  if (seeded) return;
  const claimed = await db
    .prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')`)
    .bind(key)
    .run();
  if ((claimed.meta.changes ?? 0) === 0) return;

  try {
    const existing = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM documents WHERE user_id = ?) +
           (SELECT COUNT(*) FROM folders WHERE user_id = ?) AS n`,
      )
      .bind(userId, userId)
      .first<{ n: number }>();
    if ((existing?.n || 0) > 0) return;

    const stamp = nowIso();
    const guidesId = crypto.randomUUID();
    const welcomeId = crypto.randomUUID();
    const writingId = crypto.randomUUID();
    const agentsId = crypto.randomUUID();
    const tableId = crypto.randomUUID();
    const docs = starterDocuments({ welcomeId, writingId, agentsId, tableId });
    const links = [
      [welcomeId, writingId],
      [welcomeId, agentsId],
      [agentsId, tableId],
      [tableId, welcomeId],
    ];

    await db.batch([
      db
        .prepare(
          `INSERT INTO folders (id, user_id, parent_id, name, sort_order, created_at, updated_at)
           VALUES (?, ?, NULL, ?, 0, ?, ?)`,
        )
        .bind(guidesId, userId, "Guides", stamp, stamp),
      ...docs.map((doc) =>
        db
          .prepare(
            `INSERT INTO documents (id, user_id, folder_id, title, icon, content_json, markdown, plain_text, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            doc.id,
            userId,
            guidesId,
            doc.title,
            doc.icon,
            JSON.stringify(doc.blocks),
            blocksToMarkdown(doc.blocks),
            blocksToPlainText(doc.blocks),
            stamp,
            stamp,
          ),
      ),
      ...links.map(([fromId, toId]) =>
        db.prepare(`INSERT INTO document_links (from_id, to_id) VALUES (?, ?)`).bind(fromId, toId),
      ),
      db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('welcome_id', ?)`).bind(welcomeId),
    ]);
  } catch (error) {
    await db.prepare(`DELETE FROM meta WHERE key = ?`).bind(key).run();
    throw error;
  }
}

export const STARTER_FOLDER_NAME = "Guides";

export function starterDocuments(ids: {
  welcomeId: string;
  writingId: string;
  agentsId: string;
  tableId: string;
}): { id: string; title: string; icon: string; blocks: Block[] }[] {
  const welcomeBlocks: Block[] = welcomeGuideBlocks(ids.writingId, ids.agentsId);
  const writingBlocks: Block[] = [
    p("The editor stays in formatted view. You do not need to write raw Markdown unless you want to."),
    h(2, "Slash commands"),
    bullet("Headings, quotes, lists, and checklists"),
    bullet("Code blocks, dividers, images, and tables"),
    bullet("Links to other pages in this workspace"),
    h(2, "Keyboard"),
    bullet("Ctrl or Cmd + K opens search"),
    bullet("Ctrl or Cmd + N creates a page"),
    bullet("Ctrl or Cmd + \\ toggles the sidebar"),
    bullet("Tab and Shift+Tab indent list items"),
    p([
      text("When you are ready to leave the sample notes, create a folder and start a blank page. Autosave keeps your work as you type."),
    ]),
  ];
  const agentBlocks: Block[] = [
    p("Lattice Ledger exposes a REST API and a Model Context Protocol server so agents can list, read, and edit your pages."),
    h(2, "Create a key"),
    numbered("Open Settings."),
    numbered("Create an API key and copy it immediately. It is shown once."),
    numbered("Send the key as Authorization: Bearer <key> or X-API-Key."),
    h(2, "Useful endpoints"),
    bullet("GET /api/documents lists pages"),
    bullet("GET /api/documents/:id returns blocks and Markdown"),
    bullet("POST /api/documents creates a page from Markdown or blocks"),
    bullet("PATCH /api/documents/:id updates a page"),
    p("MCP clients can connect to /mcp on this same host with the same API key."),
    p([
      text("See "),
      { type: "link", href: `/d/${ids.tableId}`, content: [text("Sample table")] },
      text(" for an example of tabular notes."),
    ]),
  ];
  const tableBlocks: Block[] = [
    p("Tables live inside a page. Use them for plans, comparisons, and checklists that need columns."),
    {
      id: crypto.randomUUID(),
      type: "table",
      props: {},
      content: {
        type: "tableContent",
        rows: [
          { cells: [[text("Item")], [text("Status")], [text("Notes")]] },
          { cells: [[text("Welcome page")], [text("Done")], [text("Seeded on first login")]] },
          { cells: [[text("Agent key")], [text("Next")], [text("Create one in Settings")]] },
          { cells: [[text("First real note")], [text("Yours")], [text("Replace this sample when ready")]] },
        ],
      },
      children: [],
    },
    p([
      text("Back to "),
      { type: "link", href: `/d/${ids.welcomeId}`, content: [text("Welcome to Lattice Ledger")] },
      text("."),
    ]),
  ];
  return [
    { id: ids.welcomeId, title: "Welcome to Lattice Ledger", icon: "✦", blocks: welcomeBlocks },
    { id: ids.writingId, title: "Writing in Lattice Ledger", icon: "✎", blocks: writingBlocks },
    { id: ids.agentsId, title: "Connect an agent", icon: "⌘", blocks: agentBlocks },
    { id: ids.tableId, title: "Sample table", icon: "▦", blocks: tableBlocks },
  ];
}

export function starterPageCatalog(): { title: string; icon: string; plainText: string }[] {
  return starterDocuments({
    welcomeId: "00000000-0000-4000-8000-000000000001",
    writingId: "00000000-0000-4000-8000-000000000002",
    agentsId: "00000000-0000-4000-8000-000000000003",
    tableId: "00000000-0000-4000-8000-000000000004",
  }).map((doc) => ({
    title: doc.title,
    icon: doc.icon,
    plainText: blocksToPlainText(doc.blocks),
  }));
}
