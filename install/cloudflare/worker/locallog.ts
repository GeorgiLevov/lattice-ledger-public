const MAX_LOG_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 240;

type LogKind = "auth" | "schema";

function clip(value: string, max = 160): string {
  return value.replace(/\s+/g, " ").slice(0, max);
}

function encodeLine(kind: LogKind, message: string, extra?: Record<string, string | number | undefined>): string {
  const parts = [`${new Date().toISOString()} ${kind} ${clip(message, 80)}`];
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) continue;
      parts.push(`${key}=${clip(String(value), 60)}`);
    }
  }
  const line = parts.join(" ");
  return line.length > MAX_LINE_BYTES ? line.slice(0, MAX_LINE_BYTES) : line;
}

function trimToCap(body: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(body).byteLength <= MAX_LOG_BYTES) return body;
  const lines = body.split("\n").filter(Boolean);
  let start = 0;
  let bytes = encoder.encode(`${lines.join("\n")}\n`).byteLength;
  while (start < lines.length && bytes > MAX_LOG_BYTES) {
    bytes -= encoder.encode(`${lines[start]}\n`).byteLength;
    start += 1;
  }
  return start < lines.length ? `${lines.slice(start).join("\n")}\n` : "";
}

export async function appendLocalLog(
  db: D1Database,
  kind: LogKind,
  message: string,
  extra?: Record<string, string | number | undefined>,
): Promise<void> {
  const line = encodeLine(kind, message, extra);
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS event_log (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          body TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    const row = await db.prepare(`SELECT body FROM event_log WHERE id = 1`).first<{ body: string }>();
    const next = trimToCap(`${row?.body ?? ""}${line}\n`);
    await db
      .prepare(
        `INSERT INTO event_log (id, body, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
      )
      .bind(next, new Date().toISOString())
      .run();
  } catch {
    // Logging must never break auth or schema handling.
  }
}

export function localLogCapBytes(): number {
  return MAX_LOG_BYTES;
}

export function trimLocalLogBody(body: string): string {
  return trimToCap(body);
}
