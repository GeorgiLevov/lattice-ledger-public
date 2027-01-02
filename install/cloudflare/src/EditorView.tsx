import { codeBlockOptions, syntaxHighlighter } from "@blocknote/code-block";
import { Bold, Code, Columns, FilePlus, FileText, Italic, Link2, MessageSquare, Sidebar } from "react-feather";
import { BlockNoteSchema, createCodeBlockSpec, defaultBlockSpecs, defaultInlineContentSpecs } from "@blocknote/core";
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions";
import { BlockNoteView } from "@blocknote/mantine";
import { redoDepth, undoDepth } from "@tiptap/pm/history";
import {
  createReactInlineContentSpec,
  getDefaultReactSlashMenuItems,
  SideMenuController,
  SuggestionMenuController,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import {
  Component,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { api } from "./api";
import { BlockGrip, GripContext, type SectionActions } from "./BlockGrip";
import { blockShortcut, runBlockCommand } from "./blockCommands";
import { columnLayout, createCallout, createColumn, createColumnList } from "./blocks";
import { safeInitialContent, sanitizeEditorContent } from "./content";
import { deriveEditorBody, editorContentKey, type EditorBody, type MaterializeReader } from "./editorSnapshot";
import { activeDialog, trapTabKey, useDialogFocus } from "./dialog";
import { usePageSearch } from "./navigation";
import { commitOpenLinkForms } from "./linkForms";
import { holdAnchor, noteDocumentChange } from "./viewport";
import type { DocumentRecord, DocumentSummary } from "./types";
import "@blocknote/mantine/style.css";
import "./viewport.css";

function pageIdFromHref(href: string): string | null {
  try {
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    const match = /^\/d\/([^/]+)$/.exec(url.pathname);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function openEditorLink(href: string) {
  const pageId = pageIdFromHref(href);
  if (pageId) {
    const hash = new URL(href, window.location.origin).hash;
    window.dispatchEvent(new CustomEvent("inkwell:open-document", { detail: pageId + hash }));
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

let suppressLinkClick = false;
let lastLinkPointer = "mouse";

function desktopLinkEdit() {
  return lastLinkPointer === "mouse";
}

type PageTarget = Pick<DocumentSummary, "id" | "title">;
type Picker = {
  mode: "link" | "create";
  query?: string;
  error?: string;
  relink?: (target: PageTarget) => void;
};

const LinkContext = createContext<{
  titles: Map<string, string>;
  openPicker: (picker: Picker) => void;
} | null>(null);

const PageLink = createReactInlineContentSpec(
  {
    type: "pageLink",
    propSchema: {
      documentId: { default: "" },
      title: { default: "Untitled" },
      labelMode: { default: "custom", values: ["auto", "custom"] },
    },
    content: "none",
  },
  {
    render: function PageReference({inlineContent, updateInlineContent}) {
      const context = useContext(LinkContext);
      const {documentId, labelMode, title} = inlineContent.props;
      const targetTitle = context?.titles.get(documentId);
      if (context && targetTitle === undefined) {
        return (
          <button
            type="button"
            className="page-link ghost"
            contentEditable={false}
            title="The linked page is unavailable"
            onClick={() => context.openPicker({
              mode: "link",
              relink: target => updateInlineContent({
                type: "pageLink",
                props: {
                  documentId: target.id,
                  title: labelMode === "auto" ? target.title : title,
                  labelMode,
                },
              }),
            })}
          >
            {title || "Untitled"} · Relink
          </button>
        );
      }
      return (
        <a
          className="page-link"
          href={`/d/${documentId}`}
          onClick={(event) => {
            event.preventDefault();
            if (suppressLinkClick) {
              suppressLinkClick = false;
              return;
            }
            window.dispatchEvent(new CustomEvent("inkwell:open-document", { detail: documentId }));
          }}
        >
          {(labelMode === "auto" && targetTitle) || title || "Untitled"}
        </a>
      );
    },
    toExternalHTML: (props) => (
      <a href={`/d/${props.inlineContent.props.documentId}`}>
        {props.inlineContent.props.title || "Untitled"}
      </a>
    ),
  },
);

// Name the native checkboxes when their node views are built. Referencing
// the text node keeps the name current without mutating ProseMirror's DOM.
const checklist = defaultBlockSpecs.checkListItem;
const namedChecklist: typeof checklist = {
  ...checklist,
  implementation: {
    ...checklist.implementation,
    render(block, editor) {
      const view = checklist.implementation.render!.call(this, block, editor);
      const input = view.dom.querySelector('input[type="checkbox"]');
      if (input && view.contentDOM) {
        view.contentDOM.id = "task-" + block.id;
        input.setAttribute("aria-labelledby", view.contentDOM.id);
        input.setAttribute("aria-label", "Checklist item");
      }
      return view;
    },
  },
};

function createEditorSchema() {
  return BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      checkListItem: namedChecklist,
      codeBlock: createCodeBlockSpec(codeBlockOptions),
      callout: createCallout(),
      columnList: createColumnList(),
      column: createColumn(),
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      pageLink: PageLink,
    },
  });
}

export type EditorInstance = ReturnType<typeof createEditorSchema>["BlockNoteEditor"];

const KEEP_TITLES = new Set([
  "Heading 1",
  "Heading 2",
  "Heading 3",
  "Bullet List",
  "Numbered List",
  "Check List",
  "Toggle List",
  "Toggle Heading 1",
  "Toggle Heading 2",
  "Toggle Heading 3",
  "Quote",
  "Code Block",
  "Divider",
  "Table",
  "Image",
  "Paragraph",
]);

type EditorViewProps = SectionActions & {
  document: DocumentRecord;
  documents: DocumentSummary[];
  theme: "light" | "dark";
  folderId: string | null;
  onChange: (payload: { content: unknown[]; markdown?: string; plainText?: string }) => void;
  onFlush: () => Promise<boolean> | void;
  onMaterialize?: (reader: MaterializeReader | null) => void;
  onWorkspaceChange: () => Promise<void>;
  onEditorReady?: (editor: EditorInstance | null) => void;
  onHistoryChange?: (state: { canUndo: boolean; canRedo: boolean }) => void;
  onBusyChange?: (busy: boolean) => void;
  shortcutsEnabled?: boolean;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBlankInlineContent(content: unknown): boolean {
  if (content == null || content === "") return true;
  if (typeof content === "string") return content.length === 0;
  if (!Array.isArray(content)) return false;
  if (content.length === 0) return true;
  return content.every((node) => {
    if (node == null || node === "") return true;
    if (typeof node === "string") return node.length === 0;
    if (!isPlainObject(node)) return false;
    if (node.type === "text" || typeof node.text === "string") {
      return typeof node.text !== "string" || node.text.length === 0;
    }
    if (node.type === "link") return isBlankInlineContent(node.content);
    return false;
  });
}

function isEmptyParagraph(block: { type: string; content?: unknown }) {
  return block.type === "paragraph" && isBlankInlineContent(block.content);
}

class EditorCrashGuard extends Component<
  { resetKey: string; onError: () => void; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onError();
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export function EditorView(props: EditorViewProps) {
  const [recoveryContent, setRecoveryContent] = useState<unknown[] | null>(null);
  useEffect(() => {
    setRecoveryContent(null);
  }, [props.document.id]);

  const recovered = recoveryContent !== null;
  const document = recovered ? { ...props.document, content: recoveryContent } : props.document;
  return (
    <EditorCrashGuard
      resetKey={`${props.document.id}:${recovered ? "fallback" : "content"}`}
      onError={() => setRecoveryContent(sanitizeEditorContent(props.document.content))}
    >
      <EditorViewReady
        key={`${props.document.id}:${recovered ? "fallback" : "content"}`}
        {...props}
        document={document}
      />
    </EditorCrashGuard>
  );
}

function EditorViewReady({
  document,
  documents,
  theme,
  folderId,
  onChange,
  onFlush,
  onMaterialize,
  onWorkspaceChange,
  onEditorReady,
  onHistoryChange,
  onBusyChange,
  onCopySection,
  onExtractSection,
  shortcutsEnabled = true,
}: EditorViewProps) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pageLinkBar, setPageLinkBar] = useState<{
    anchor: HTMLAnchorElement;
    documentId: string;
    pos: number;
  } | null>(null);
  const pageLinkHide = useRef(0);
  const [recentLink, setRecentLink] = useState<PageTarget | null>(null);
  const creating = useRef(false);
  const busyCount = useRef(0);
  const markBusy = (delta: number) => {
    busyCount.current = Math.max(0, busyCount.current + delta);
    onBusyChange?.(busyCount.current > 0);
  };
  const linkContext = useMemo(() => {
    const titles = new Map(documents.map(item => [item.id, item.title]));
    titles.set(document.id, document.title);
    if (recentLink) titles.set(recentLink.id, recentLink.title);
    document.links.forEach(link => titles.set(link.id, link.title));
    return { titles, openPicker: setPicker };
  }, [documents, document.id, document.title, document.links, recentLink]);
  const [linkOpen, setLinkOpen] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const schema = useMemo(createEditorSchema, []);
  const [initialContent] = useState(() => safeInitialContent(document.content));

  const editor = useCreateBlockNote({
    schema,
    initialContent: initialContent as never,
    extensions: [syntaxHighlighter],
    domAttributes: { editor: { "aria-label": "Page content", "aria-multiline": "true" } },
    tables: { headers: true },
    dropCursor: { width: 2, color: "var(--accent)" },
    links: {
      onClick: (event) => {
        if (suppressLinkClick) {
          suppressLinkClick = false;
          event.preventDefault();
          return true;
        }
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return false;
        }
        const anchor = event.target instanceof Element ? event.target.closest("a") : null;
        const href = anchor?.getAttribute("href");
        if (!href) return false;
        event.preventDefault();
        if (!desktopLinkEdit() || pageIdFromHref(href)) openEditorLink(href);
        return true;
      },
    },
    uploadFile: async (file) => {
      markBusy(1);
      try {
        setUploadError("");
        const uploaded = await api.upload(file, document.id);
        return uploaded.file.url;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";
        setUploadError(message);
        throw error;
      } finally {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
        markBusy(-1);
      }
    },
  });

  // BlockNote fills in missing IDs and defaults. Compare the editor's normalized
  // document, rather than its lossy Markdown projection or the raw API input.
  const [initialBody] = useState(() => ({
    key: JSON.stringify(editor.document),
    content: document.content,
    markdown: document.markdown,
    plainText: document.plainText,
  }));
  const lastDoc = useRef(editor.prosemirrorState.doc);
  const lastEmitted = useRef(initialBody.key);
  const cachedBody = useRef<{ doc: typeof lastDoc.current; body: EditorBody } | null>(null);
  const materialize = useCallback((): EditorBody => {
    const doc = editor.prosemirrorState.doc;
    if (cachedBody.current?.doc === doc) return cachedBody.current.body;
    const body = deriveEditorBody(
      editor.document as unknown[],
      (blocks) => editor.blocksToMarkdownLossy(blocks as never),
      initialBody,
    );
    cachedBody.current = { doc, body };
    return body;
  }, [editor, initialBody]);
  const emitChange = useCallback(() => {
    const doc = editor.prosemirrorState.doc;
    if (lastDoc.current === doc) return;
    lastDoc.current = doc;
    const content = editor.document as unknown[];
    const key = editorContentKey(content);
    if (lastEmitted.current === key) return;
    lastEmitted.current = key;
    cachedBody.current = null;
    onChange({ content });
  }, [editor, onChange]);

  useEffect(() => {
    const reader = { id: document.id, read: materialize };
    onMaterialize?.(reader);
    return () => onMaterialize?.(null);
  }, [document.id, materialize, onMaterialize]);

  useEffect(() => {
    const onViewport = () => {
      if (commitOpenLinkForms()) {
        queueMicrotask(() => {
          emitChange();
          void onFlush();
        });
      } else {
        void onFlush();
      }
    };
    window.visualViewport?.addEventListener("resize", onViewport);
    window.addEventListener("resize", onViewport);
    window.addEventListener("pagehide", onViewport);
    return () => {
      window.visualViewport?.removeEventListener("resize", onViewport);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("pagehide", onViewport);
    };
  }, [emitChange, onFlush]);

  useEffect(() => {
    const root = window.document.querySelector<HTMLElement>(".editor-shell .ProseMirror");
    if (!root) return;
    let timer = 0;
    const clearTimer = () => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
    };
    const onPointerDown = (event: PointerEvent) => {
      lastLinkPointer = event.pointerType || "mouse";
      if (event.pointerType === "mouse") return;
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor || !root.contains(anchor)) return;
      suppressLinkClick = false;
      clearTimer();
      timer = window.setTimeout(() => {
        suppressLinkClick = true;
        const range = window.document.createRange();
        range.selectNodeContents(anchor);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }, 450);
    };
    const onPointerEnd = () => clearTimer();
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressLinkClick) return;
      event.preventDefault();
      event.stopPropagation();
      suppressLinkClick = false;
    };
    const onContextMenu = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor || !root.contains(anchor)) return;
      if (window.matchMedia("(max-width: 899px)").matches) event.preventDefault();
    };
    root.addEventListener("pointerdown", onPointerDown);
    root.addEventListener("pointerup", onPointerEnd);
    root.addEventListener("pointercancel", onPointerEnd);
    root.addEventListener("click", onClickCapture, true);
    root.addEventListener("contextmenu", onContextMenu);
    return () => {
      clearTimer();
      root.removeEventListener("pointerdown", onPointerDown);
      root.removeEventListener("pointerup", onPointerEnd);
      root.removeEventListener("pointercancel", onPointerEnd);
      root.removeEventListener("click", onClickCapture, true);
      root.removeEventListener("contextmenu", onContextMenu);
    };
  }, [editor]);

  useEffect(() => {
    const root = editor.prosemirrorView.dom;
    let showTimer = 0;
    const clearHide = () => {
      window.clearTimeout(pageLinkHide.current);
      pageLinkHide.current = 0;
    };
    const clearTimers = () => {
      window.clearTimeout(showTimer);
      clearHide();
      showTimer = 0;
    };
    const pageAnchor = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLAnchorElement>("a.page-link") : null;
    const showFor = (anchor: HTMLAnchorElement) => {
      const href = anchor.getAttribute("href") ?? "";
      const documentId = pageIdFromHref(href);
      if (!documentId || !root.contains(anchor)) return;
      const pos = editor.prosemirrorView.posAtDOM(anchor, 0);
      setPageLinkBar({ anchor, documentId, pos });
    };
    const onMouseOver = (event: MouseEvent) => {
      const anchor = pageAnchor(event.target);
      if (!anchor || !root.contains(anchor)) return;
      clearHide();
      window.clearTimeout(showTimer);
      showTimer = window.setTimeout(() => showFor(anchor), 250);
    };
    const onMouseOut = (event: MouseEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Element && (next.closest("a.page-link") || next.closest(".page-link-toolbar"))) return;
      window.clearTimeout(showTimer);
      showTimer = 0;
      pageLinkHide.current = window.setTimeout(() => setPageLinkBar(null), 250);
    };
    const onSelection = () => {
      const { selection } = editor.prosemirrorState;
      const node = selection.empty ? null : editor.prosemirrorState.doc.nodeAt(selection.from);
      if (node?.type.name !== "pageLink") return;
      const dom = editor.prosemirrorView.nodeDOM(selection.from);
      const anchor = dom instanceof HTMLAnchorElement && dom.classList.contains("page-link")
        ? dom
        : dom instanceof Element ? dom.querySelector<HTMLAnchorElement>("a.page-link") : null;
      if (anchor) showFor(anchor);
    };
    root.addEventListener("mouseover", onMouseOver);
    root.addEventListener("mouseout", onMouseOut);
    const stopSelection = editor.onSelectionChange(onSelection);
    return () => {
      clearTimers();
      root.removeEventListener("mouseover", onMouseOver);
      root.removeEventListener("mouseout", onMouseOut);
      stopSelection();
    };
  }, [editor]);

  useEffect(() => {
    onEditorReady?.(editor);
    return () => onEditorReady?.(null);
  }, [editor, onEditorReady]);

  useEffect(() => {
    const shell = window.document.querySelector<HTMLElement>(".editor-shell");
    if (!shell) return;
    return holdAnchor(shell);
  }, [document.id]);

  useEffect(() => editor.onChange(() => noteDocumentChange()), [editor]);

  useEffect(() => {
    const root = editor.prosemirrorView.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = blockShortcut(event);
      if (!action || event.defaultPrevented || event.isComposing || event.getModifierState("AltGraph")) return;
      const nativeMove = !event.altKey && (action === "moveUp" || action === "moveDown");
      if (!shortcutsEnabled || activeDialog() || !event.cancelable ||
          !(event.target instanceof Element) ||
          event.target.closest('input, button, textarea, select, [contenteditable="false"]') ||
          root.ownerDocument.querySelector(".bn-suggestion-menu")) {
        if (nativeMove) event.stopPropagation();
        return;
      }
      if ((event.repeat && action === "delete") || runBlockCommand(editor, action)) {
        event.preventDefault();
        event.stopPropagation();
      } else if (nativeMove) event.stopPropagation();
    };
    root.addEventListener("keydown", onKeyDown, true);
    return () => root.removeEventListener("keydown", onKeyDown, true);
  }, [editor, shortcutsEnabled]);

  useEffect(() => {
    let previous: { canUndo: boolean; canRedo: boolean } | undefined;
    const sync = () => {
      const state = editor.prosemirrorState;
      const canUndo = undoDepth(state) > 0;
      const canRedo = redoDepth(state) > 0;
      if (canUndo === previous?.canUndo && canRedo === previous.canRedo) return;
      previous = { canUndo, canRedo };
      onHistoryChange?.(previous);
    };
    const unsubscribe = editor.onChange(sync);
    sync();
    const onUndo = () => { editor.undo(); editor.focus(); };
    const onRedo = () => { editor.redo(); editor.focus(); };
    window.addEventListener("inkwell:undo", onUndo);
    window.addEventListener("inkwell:redo", onRedo);
    return () => {
      unsubscribe();
      onHistoryChange?.({ canUndo: false, canRedo: false });
      window.removeEventListener("inkwell:undo", onUndo);
      window.removeEventListener("inkwell:redo", onRedo);
    };
  }, [editor, onHistoryChange]);

  const closePicker = () => {
    if (creating.current) return;
    setPicker(null);
    editor.focus();
  };

  const insertPageLink = useCallback(
    (item: PageTarget) => {
      setRecentLink(item);
      if (picker?.relink) picker.relink(item);
      else {
        editor.insertInlineContent([
          { type: "pageLink", props: { documentId: item.id, title: item.title, labelMode: "auto" } },
          " ",
        ]);
      }
      setPicker(null);
      editor.focus();
    },
    [editor, picker],
  );

  const createAndLink = useCallback(
    async (title: string) => {
      if (creating.current) return;
      creating.current = true;
      markBusy(1);
      try {
        const created = await api.createDocument({
          title: title.trim() || "Untitled",
          folderId,
          markdown: "",
        });
        insertPageLink(created.document);
        void onWorkspaceChange().catch(() => setUploadError("Page created. Refresh the sidebar to see it."));
      } finally {
        creating.current = false;
        markBusy(-1);
      }
    },
    [folderId, insertPageLink, onWorkspaceChange],
  );

  const getSlashItems = useCallback(
    async (query: string) => {
      const defaults = getDefaultReactSlashMenuItems(editor).filter((item) => KEEP_TITLES.has(item.title));
      const extras: DefaultReactSuggestionItem[] = [
        {
          title: "Callout",
          icon: <MessageSquare size={18} aria-hidden="true" />,
          subtext: "Choose an icon and a background",
          aliases: ["callout", "note", "alert"],
          group: "Basic blocks",
          onItemClick: () =>
            insertOrUpdateBlockForSlashMenu(editor, {
              type: "callout",
              props: { emoji: "💡", tone: "plain" },
              content: "",
            }),
        },
        {
          title: "2 columns",
          icon: <Sidebar size={18} aria-hidden="true" />,
          subtext: "Side-by-side layout",
          aliases: ["columns", "two columns"],
          group: "Layout",
          onItemClick: () => insertColumns(editor, 2),
        },
        {
          title: "3 columns",
          icon: <Columns size={18} aria-hidden="true" />,
          subtext: "Three-column layout",
          aliases: ["columns", "three columns"],
          group: "Layout",
          onItemClick: () => insertColumns(editor, 3),
        },
        {
          title: "Bold",
          icon: <Bold size={18} aria-hidden="true" />,
          subtext: "Make the selected text bold",
          aliases: ["bold", "strong"],
          group: "Formatting",
          onItemClick: () => editor.toggleStyles({ bold: true }),
        },
        {
          title: "Italic",
          icon: <Italic size={18} aria-hidden="true" />,
          subtext: "Make the selected text italic",
          aliases: ["italic", "emphasis"],
          group: "Formatting",
          onItemClick: () => editor.toggleStyles({ italic: true }),
        },
        {
          title: "Strikethrough",
          icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M17 6c-1-3-10-3-10 1 0 2 2 3 5 4m-5 6c2 4 10 4 10 0 0-1-1-2-2-2M4 12h16" /></svg>,
          subtext: "Strike through the selected text",
          aliases: ["strike", "strikethrough"],
          group: "Formatting",
          onItemClick: () => editor.toggleStyles({ strike: true }),
        },
        {
          title: "Inline code",
          icon: <Code size={18} aria-hidden="true" />,
          subtext: "Format the selection as code",
          aliases: ["code", "inline"],
          group: "Formatting",
          onItemClick: () => editor.toggleStyles({ code: true }),
        },
        {
          title: "Link",
          icon: <Link2 size={18} aria-hidden="true" />,
          subtext: "Add a web link",
          aliases: ["link", "url", "href"],
          group: "Formatting",
          onItemClick: () => setLinkOpen(true),
        },
        {
          title: "Link to page",
          icon: <FileText size={18} aria-hidden="true" />,
          subtext: "Reference another document",
          aliases: ["page", "reference", "wikilink"],
          group: "Pages",
          onItemClick: () => setPicker({mode: "link"}),
        },
        {
          title: "New page",
          icon: <FilePlus size={18} aria-hidden="true" />,
          subtext: "Create a document and link to it",
          aliases: ["newpage", "create page"],
          group: "Pages",
          onItemClick: () => setPicker({mode: "create"}),
        },
      ];
      return filterSuggestionItems([...extras, ...defaults], query);
    },
    [editor],
  );

  const getPageItems = useCallback(
    async (query: string) => {
      const items: DefaultReactSuggestionItem[] = documents
        .filter((item) => item.id !== document.id)
        .map((item) => ({
          title: item.title,
          icon: <FileText size={18} aria-hidden="true" />,
          subtext: "Link to this page",
          aliases: [item.title],
          group: "Pages",
          onItemClick: () => insertPageLink(item),
        }));
      items.unshift({
        title: query.trim() ? `Create “${query.trim()}”` : "Create a new page",
        subtext: "Make a document and link it here",
        icon: <FilePlus size={18} aria-hidden="true" />,
        aliases: ["new", "create"],
        group: "Pages",
        onItemClick: () => {
          const title = query.trim() || "Untitled";
          void createAndLink(title).catch(error => {
            setPicker({ mode: "create", query: title, error: creationError(error) });
          });
        },
      });
      const filtered = filterSuggestionItems(items, query);
      filtered.push({
        title: "Search all pages…",
        group: "Pages",
        onItemClick: () => setPicker({ mode: "link", query }),
      });
      return filtered;
    },
    [createAndLink, document.id, documents, insertPageLink],
  );

  const closeLinkModal = () => {
    setLinkOpen(false);
    editor.focus();
  };

  return (
    <div className="editor-shell">
      {uploadError ? <p className="error editor-banner">{uploadError}</p> : null}
      <LinkContext.Provider value={linkContext}>
      <BlockNoteView
        editor={editor}
        theme={theme}
        sideMenu={false}
        slashMenu={false}
        emojiPicker={false}
        comments={false}
        onChange={emitChange}
      >
        <GripContext.Provider value={{ editor, onCopySection, onExtractSection }}>
          <SideMenuController sideMenu={BlockGrip} />
        </GripContext.Provider>
        <SuggestionMenuController triggerCharacter="/" getItems={getSlashItems} />
        <SuggestionMenuController triggerCharacter="[[" getItems={getPageItems} />
      </BlockNoteView>
      </LinkContext.Provider>
      <CodeCopyButtons editor={editor} />
      {pageLinkBar ? (
        <div
          className="bn-toolbar bn-link-toolbar page-link-toolbar"
          style={{
            position: "fixed",
            top: Math.max(8, pageLinkBar.anchor.getBoundingClientRect().top - 48),
            left: pageLinkBar.anchor.getBoundingClientRect().left,
            zIndex: 50,
          }}
          onMouseEnter={() => {
            window.clearTimeout(pageLinkHide.current);
            pageLinkHide.current = 0;
          }}
          onMouseLeave={() => setPageLinkBar(null)}
        >
          <button type="button" className="bn-toolbar-button" onClick={() => {
            window.dispatchEvent(new CustomEvent("inkwell:open-document", { detail: pageLinkBar.documentId }));
            setPageLinkBar(null);
          }}>Open</button>
          <button type="button" className="bn-toolbar-button" onClick={() => {
            const { pos } = pageLinkBar;
            setPageLinkBar(null);
            setPicker({
              mode: "link",
              relink: target => {
                const node = editor.prosemirrorState.doc.nodeAt(pos);
                if (!node || node.type.name !== "pageLink") return;
                editor.prosemirrorView.dispatch(editor.prosemirrorState.tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  documentId: target.id,
                  title: node.attrs.labelMode === "auto" ? target.title : node.attrs.title,
                }));
              },
            });
          }}>Change</button>
          <button type="button" className="bn-toolbar-button" onClick={() => {
            const node = editor.prosemirrorState.doc.nodeAt(pageLinkBar.pos);
            if (node?.type.name === "pageLink") {
              editor.prosemirrorView.dispatch(
                editor.prosemirrorState.tr.delete(pageLinkBar.pos, pageLinkBar.pos + node.nodeSize),
              );
            }
            setPageLinkBar(null);
            editor.focus();
          }}>Remove</button>
        </div>
      ) : null}
      {picker ? (
        <PagePicker
          picker={picker}
          documentId={document.id}
          onClose={closePicker}
          onPick={insertPageLink}
          onCreate={createAndLink}
        />
      ) : null}
      {linkOpen ? <LinkDialog editor={editor} onClose={closeLinkModal} /> : null}
    </div>
  );
}

function LinkDialog({ editor, onClose }: {editor: EditorInstance; onClose: () => void}) {
  useDialogFocus(onClose);
  const [url, setUrl] = useState("https://");
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-link-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
        onSubmit={(event) => {
          event.preventDefault();
          const href = url.trim();
          if (!URL.canParse(href) || !["http:", "https:", "mailto:", "tel:"].includes(new URL(href).protocol)) {
            setInvalid(true);
            return;
          }
          editor.createLink(href, editor.getSelectedText() ? undefined : href);
          onClose();
        }}
      >
        <h2 id="add-link-title">Add link</h2>
        <input
          autoFocus
          aria-label="Link URL"
          aria-invalid={invalid}
          value={url}
          onChange={event => { setUrl(event.target.value); setInvalid(false); }}
          placeholder="https://"
        />
        {invalid ? <p className="error" role="alert">Enter a valid web, email or telephone URL.</p> : null}
        <button type="submit">Insert link</button>
        <button type="button" className="ghost" onClick={onClose}>Close</button>
      </form>
    </div>
  );
}

function CodeCopyButtons({ editor }: { editor: EditorInstance }) {
  const [items, setItems] = useState<Array<{ id: string; top: number; left: number; text: string }>>([]);
  const [copiedId, setCopiedId] = useState("");
  const copiedTimer = useRef(0);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      const shell = window.document.querySelector(".editor-shell");
      if (!shell) return;
      const shellRect = shell.getBoundingClientRect();
      const next = [...window.document.querySelectorAll('[data-content-type="codeBlock"]')].map((block, index) => {
        const rect = block.getBoundingClientRect();
        return {
          id: block.closest("[data-id]")?.getAttribute("data-id") || String(index),
          top: rect.top - shellRect.top + shell.scrollTop + 8,
          left: rect.right - shellRect.left - 68,
          text: block.querySelector("pre")?.innerText || "",
        };
      });
      setItems((current) => (sameCopyItems(current, next) ? current : next));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };

    update();
    const observed =
      window.document.querySelector(".editor-shell .bn-container") ||
      window.document.querySelector(".editor-shell .bn-editor") ||
      window.document.querySelector(".editor-shell");
    const observer = new MutationObserver(schedule);
    if (observed) {
      observer.observe(observed, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }
    const unsubscribe = editor.onChange(() => {
      schedule();
    });
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      unsubscribe();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [editor]);

  useEffect(() => {
    return () => {
      window.clearTimeout(copiedTimer.current);
    };
  }, []);

  return (
    <>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="code-copy"
          style={{ top: item.top, left: item.left }}
          onClick={async () => {
            await navigator.clipboard.writeText(item.text);
            setCopiedId(item.id);
            window.clearTimeout(copiedTimer.current);
            copiedTimer.current = window.setTimeout(() => setCopiedId(""), 1200);
          }}
        >
          {copiedId === item.id ? "Copied" : "Copy"}
        </button>
      ))}
    </>
  );
}

function sameCopyItems(
  current: Array<{ id: string; top: number; left: number; text: string }>,
  next: Array<{ id: string; top: number; left: number; text: string }>,
) {
  if (current.length !== next.length) return false;
  return current.every(
    (item, index) =>
      item.id === next[index].id &&
      item.top === next[index].top &&
      item.left === next[index].left &&
      item.text === next[index].text,
  );
}

function cursorInsideColumn(editor: EditorInstance) {
  const position = editor.getTextCursorPosition();
  if (position.parentBlock?.type === "column" || position.parentBlock?.type === "columnList") {
    return true;
  }
  let current: typeof position.block | undefined = position.block;
  while (current) {
    if (current.type === "column" || current.type === "columnList") return true;
    current = editor.getParentBlock(current.id);
  }
  return false;
}

function insertColumns(editor: EditorInstance, count: 2 | 3) {
  const current = editor.getTextCursorPosition().block;
  if (cursorInsideColumn(editor)) {
    if (!isEmptyParagraph(current)) {
      try {
        editor.insertBlocks([{ type: "paragraph", content: "" }], current, "after");
      } catch {
        // Nested column layouts are not allowed; keep the current column content.
      }
    }
    return;
  }
  const [layout] = isEmptyParagraph(current)
    ? editor.replaceBlocks([current], [columnLayout(count)]).insertedBlocks
    : editor.insertBlocks([columnLayout(count)], current, "after");
  const first = layout?.children[0]?.children[0];
  if (first) editor.setTextCursorPosition(first, "start");
}

function creationError(error: unknown) {
  const reason = error instanceof Error ? error.message : "Check your connection.";
  return `Could not create this page. ${reason} Try again.`;
}

function PagePicker(props: {
  picker: Picker;
  documentId: string;
  onClose: () => void;
  onPick: (item: DocumentSummary) => void;
  onCreate: (title: string) => Promise<void>;
}) {
  useDialogFocus(props.onClose);
  const [query, setQuery] = useState(props.picker.query ?? "");
  const [error, setError] = useState(props.picker.error ?? "");
  const [submitting, setSubmitting] = useState(false);
  const create = props.picker.mode === "create";
  const label = create ? "New page title" : "Search pages";
  const title = query.trim() || "Untitled";
  const search = usePageSearch(query.slice(0, 200));
  const filtered = search.results.filter(item => item.id !== props.documentId);
  const submit = async () => {
    if (submitting || query.length > 500) return;
    setSubmitting(true);
    setError("");
    try {
      await props.onCreate(title);
    } catch (error) {
      setError(creationError(error));
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-picker-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
        onSubmit={event => {
          event.preventDefault();
          if (submitting) return;
          if (create) void submit();
          else if (!search.loading && filtered[0]) props.onPick(filtered[0]);
        }}
      >
        <h2 id="page-picker-title">{create ? "Create a linked page" : "Link to a page"}</h2>
        <input
          autoFocus
          aria-label={label}
          placeholder={label}
          value={query}
          readOnly={submitting}
          aria-invalid={query.length > 500}
          onChange={(event) => {
            setQuery(event.target.value);
            setError("");
          }}
        />
        {query.length > 500 ? <p role="alert" className="error">Page titles must be 500 characters or fewer.</p> : null}
        {error ? <p role="alert" className="error">{error}</p> : null}
        {create || query.trim() ? (
          <button
            type={create ? "submit" : "button"}
            disabled={submitting || query.length > 500}
            onClick={create ? undefined : () => void submit()}
          >
            {submitting ? "Creating…" : `Create “${title}”`}
          </button>
        ) : null}
        <div className="search-results" aria-busy={search.loading}>
          {filtered.map(doc => (
            <button key={doc.id} type="button" disabled={submitting} onClick={() => props.onPick(doc)}>
              {doc.icon || "📄"} {doc.title}
            </button>
          ))}
          {search.error ? (
            <button type="button" onClick={search.retry}>Search failed. Retry search</button>
          ) : search.more ? (
            <button type="button" disabled={search.loading} onClick={search.loadMore}>Load more pages</button>
          ) : !search.loading && !filtered.length ? (
            <p className="hint">No matching pages.</p>
          ) : null}
        </div>
        <button type="button" className="ghost" disabled={submitting} onClick={props.onClose}>
          Close
        </button>
      </form>
    </div>
  );
}
