import { blocksToMarkdown, blocksToPlainText } from "./markdown";
import { updateDocument } from "./store";
import type { Block } from "./types";

export const WELCOME_TITLE = "Welcome to Lattice Ledger";
export const LEGACY_WELCOME_TITLE = "Welcome to Inkwell";
const WRITING_TITLE = "Writing in Lattice Ledger";
const LEGACY_WRITING_TITLE = "Writing in Inkwell";

const TRUNCATED_BODIES = new Set([
  "",
  WELCOME_TITLE,
  `${WELCOME_TITLE}/`,
  LEGACY_WELCOME_TITLE,
  `${LEGACY_WELCOME_TITLE}/`,
]);

function text(value: string, styles: Record<string, boolean> = {}) {
  return { type: "text" as const, text: value, styles };
}

function paragraph(content: unknown): Block {
  return { id: crypto.randomUUID(), type: "paragraph", props: {}, content, children: [] };
}

function heading(level: number, value: string): Block {
  return {
    id: crypto.randomUUID(),
    type: "heading",
    props: { level },
    content: [text(value)],
    children: [],
  };
}

function numbered(value: string): Block {
  return { id: crypto.randomUUID(), type: "numberedListItem", props: {}, content: [text(value)], children: [] };
}

function check(value: string, checked = false): Block {
  return {
    id: crypto.randomUUID(),
    type: "checkListItem",
    props: { checked },
    content: [text(value)],
    children: [],
  };
}

function callout(tone: "tip" | "info", emoji: string, content: unknown): Block {
  return {
    id: crypto.randomUUID(),
    type: "callout",
    props: { tone, emoji },
    content,
    children: [],
  };
}

function pageLink(documentId: string, title: string) {
  return { type: "pageLink" as const, props: { documentId, title } };
}

export function isTruncatedWelcomeBody(markdown: string, plainText = ""): boolean {
  const body = markdown.trim();
  const plain = plainText.trim();
  if (TRUNCATED_BODIES.has(body)) return true;
  if (plain && TRUNCATED_BODIES.has(plain) && body.length <= 32) return true;
  return (
    body.length > 0 &&
    body.length <= 32 &&
    (body.startsWith(WELCOME_TITLE) || body.startsWith(LEGACY_WELCOME_TITLE)) &&
    !body.includes("\n")
  );
}

export function welcomeGuideBlocks(writingId?: string | null, agentsId?: string | null): Block[] {
  const useful: unknown[] = [text("Read ")];
  if (writingId) useful.push(pageLink(writingId, WRITING_TITLE));
  else useful.push(text(WRITING_TITLE));
  useful.push(text(" for editor shortcuts, then "));
  if (agentsId) useful.push(pageLink(agentsId, "Connect an agent"));
  else useful.push(text("Connect an agent"));
  useful.push(text(" when you want AI tools to read and update these notes."));

  return [
    paragraph([
      text(
        "This is your private writing workspace. Pages are made of blocks, so you can type normally and format with the slash menu.",
      ),
    ]),
    callout("tip", "💡", [
      text(
        "Type / to insert a heading, list, table, image, callout, or divider. Press Ctrl or Cmd + K to search. Search matches word prefixes, so Welc finds this page.",
      ),
    ]),
    heading(2, "Start here"),
    numbered("Choose New page in the sidebar to start writing."),
    numbered("Create a folder to keep related pages together."),
    numbered("Type [[ to link or create a page."),
    numbered("Open Settings to create an API key for an agent."),
    heading(2, "Search and agents"),
    paragraph([
      text(
        "Search looks through titles and page text. Agents can use the same notes through the REST API or MCP after you create a key in Settings.",
      ),
    ]),
    callout("info", "ℹ️", [
      text("On a phone, tap the arrows next to the title to open the sidebar. Hold a folder for more actions. Select text and swipe the formatting bar to see more tools."),
    ]),
    heading(2, "A few useful pages"),
    paragraph(useful),
    check("Create your first page"),
    check("Try a table"),
    check("Connect an agent with an API key"),
  ];
}

type WelcomeRow = {
  id: string;
  user_id: string;
  title: string;
  markdown: string;
  plain_text: string;
};

let restoreSettled = false;

export function resetWelcomeRestoreCache(): void {
  restoreSettled = false;
}

async function findWelcome(db: D1Database): Promise<WelcomeRow | null> {
  const meta = await db.prepare(`SELECT value FROM meta WHERE key = 'welcome_id'`).first<{ value: string }>();
  if (meta?.value) {
    const byId = await db
      .prepare(`SELECT id, user_id, title, markdown, plain_text FROM documents WHERE id = ?`)
      .bind(meta.value)
      .first<WelcomeRow>();
    if (byId) return byId;
  }
  const byTitle = await db
    .prepare(`SELECT id, user_id, title, markdown, plain_text FROM documents WHERE title = ? LIMIT 1`)
    .bind(WELCOME_TITLE)
    .first<WelcomeRow>();
  if (byTitle) return byTitle;
  return db
    .prepare(`SELECT id, user_id, title, markdown, plain_text FROM documents WHERE title = ? LIMIT 1`)
    .bind(LEGACY_WELCOME_TITLE)
    .first<WelcomeRow>();
}

async function pageIdByTitle(db: D1Database, userId: string, title: string): Promise<string | null> {
  const row = await db
    .prepare(`SELECT id FROM documents WHERE user_id = ? AND title = ? LIMIT 1`)
    .bind(userId, title)
    .first<{ id: string }>();
  return row?.id ?? null;
}

export async function restoreWelcomeGuide(db: D1Database): Promise<boolean> {
  if (restoreSettled) return false;
  const welcome = await findWelcome(db);
  if (!welcome) return false;
  if (!isTruncatedWelcomeBody(welcome.markdown, welcome.plain_text)) {
    restoreSettled = true;
    return false;
  }

  const writingId =
    (await pageIdByTitle(db, welcome.user_id, WRITING_TITLE)) ||
    (await pageIdByTitle(db, welcome.user_id, LEGACY_WRITING_TITLE));
  const agentsId = await pageIdByTitle(db, welcome.user_id, "Connect an agent");
  const blocks = welcomeGuideBlocks(writingId, agentsId);
  await updateDocument(db, welcome.user_id, welcome.id, {
    content: blocks,
    markdown: blocksToMarkdown(blocks),
    plainText: blocksToPlainText(blocks),
    force: true,
  });
  restoreSettled = true;
  return true;
}

export async function restoreWelcomeGuideSafe(db: D1Database): Promise<void> {
  try {
    await restoreWelcomeGuide(db);
  } catch (error) {
    try {
      const { appendLocalLog } = await import("./locallog");
      await appendLocalLog(db, "schema", "welcome restore failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // Logging must not take down document reads.
    }
  }
}
