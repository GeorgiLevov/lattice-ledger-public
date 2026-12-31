export type EditorBody = {
  content: unknown[];
  markdown: string;
  plainText: string;
};

export type InitialEditorBody = EditorBody & { key: string };

export const DRAFT_PERSIST_MS = 250;

export type MaterializeReader = {
  id: string;
  read: () => EditorBody;
};

export function titleForDraft(
  liveTitle: string | undefined,
  pendingTitle: string | undefined,
): string | undefined {
  if ((liveTitle ?? "").length > 500) return liveTitle;
  return pendingTitle ?? liveTitle;
}

export function armDraftTimer(running: number, start: () => number): number {
  return running || start();
}

export function readerMatchesDocument(
  reader: MaterializeReader | null,
  documentId: string | null | undefined,
): reader is MaterializeReader {
  return Boolean(reader && documentId && reader.id === documentId);
}

export function plainTextFromMarkdown(markdown: string): string {
  return markdown.replace(/[#>*`[\]()!-]/g, " ").replace(/\s+/g, " ").trim();
}

export function editorContentKey(content: unknown): string {
  return JSON.stringify(content);
}

export function deriveEditorBody(
  content: unknown[],
  toMarkdown: (blocks: unknown[]) => string,
  initial: InitialEditorBody,
): EditorBody {
  if (editorContentKey(content) === initial.key) {
    return {
      content: initial.content,
      markdown: initial.markdown,
      plainText: initial.plainText,
    };
  }
  const markdown = toMarkdown(content);
  return { content, markdown, plainText: plainTextFromMarkdown(markdown) };
}

export function bodyIsDerived(
  payload: { markdown?: string; plainText?: string },
): payload is { markdown: string; plainText: string } {
  return typeof payload.markdown === "string" && typeof payload.plainText === "string";
}
