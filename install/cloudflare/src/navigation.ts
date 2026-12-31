import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { DocumentSummary, Folder, Workspace } from "./types";
import "./navigation.css";

export function folderOptions(folders: Folder[], movingId?: string) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const options: { id: string; name: string }[] = [];
  for (const folder of folders) {
    const path: string[] = [];
    const seen = new Set<string>();
    let current: Folder | undefined = folder;
    while (current && current.id !== movingId && !seen.has(current.id)) {
      seen.add(current.id);
      path.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    if (!current) options.push({ id: folder.id, name: path.join(" / ") });
  }
  return options;
}

function appendUnique(current: DocumentSummary[], more: DocumentSummary[]) {
  const ids = new Set(current.map((item) => item.id));
  return current.concat(more.filter((item) => !ids.has(item.id)));
}

type SearchRequest = { query: string; cursor?: string };
type SearchPage = {
  request: SearchRequest;
  results: DocumentSummary[];
  nextCursor?: string;
  error?: string;
};

export function usePageSearch(query: string, initial?: DocumentSummary[], initialCursor?: string) {
  const q = query.trim();
  const [request, setRequest] = useState<SearchRequest>({ query: q });
  const [page, setPage] = useState<SearchPage | null>(null);
  if (request.query !== q) setRequest({ query: q });

  useEffect(() => {
    const { query, cursor } = request;
    if (!query && !cursor && initial) {
      setPage({ request, results: initial, nextCursor: initialCursor });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { results, nextCursor } = await api.search(query, cursor, controller.signal);
        if (controller.signal.aborted) return;
        setPage((current) => ({
          request,
          results: cursor && current ? appendUnique(current.results, results) : results,
          nextCursor,
        }));
      } catch (error) {
        if (controller.signal.aborted) return;
        setPage((current) => ({
          request,
          results: cursor && current ? current.results : [],
          error: error instanceof Error ? error.message : "Could not search pages",
          nextCursor: cursor,
        }));
      }
    }, cursor ? 0 : 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, initial, initialCursor]);

  const loading = page?.request !== request;
  const visible = !loading || request.cursor;
  const fetchPage = () => {
    if (!loading) setRequest({ query: q, cursor: page?.nextCursor });
  };
  return {
    results: visible && page ? page.results : [],
    loading,
    error: !loading ? page.error : undefined,
    more: Boolean(visible && page?.nextCursor),
    loadMore: fetchPage,
    retry: fetchPage,
  };
}

type FolderPage = {
  documents: DocumentSummary[];
  nextCursor?: string;
  loading?: boolean;
  error?: string;
};

export function useFolderPages(workspace: Workspace | null) {
  const [pages, setPages] = useState<Record<string, FolderPage>>({});
  const [snapshot, setSnapshot] = useState(workspace?.folderCursors);
  if (snapshot !== workspace?.folderCursors) {
    setSnapshot(workspace?.folderCursors);
    setPages({});
  }
  async function load(folderId: string | null) {
    const key = folderId ?? "root";
    const page = pages[key] ?? { documents: [], nextCursor: workspace?.folderCursors?.[key] };
    if (!page.nextCursor || page.loading) return;
    const pending = { ...page, loading: true, error: undefined };
    setPages((current) => ({ ...current, [key]: pending }));
    let updated: FolderPage;
    try {
      const { documents, nextCursor } = await api.listDocuments(folderId, page.nextCursor);
      updated = { documents: appendUnique(page.documents, documents), nextCursor };
    } catch (error) {
      updated = { ...page, error: error instanceof Error ? error.message : "Could not load more pages" };
    }
    setPages((current) => current[key] === pending ? { ...current, [key]: updated } : current);
  }
  const documents = useMemo(() =>
    appendUnique(workspace?.documents ?? [], Object.values(pages).flatMap((page) => page.documents)),
    [workspace, pages],
  );
  function forFolder(folderId: string | null) {
    const key = folderId ?? "root";
    return pages[key] ?? { documents: [], nextCursor: workspace?.folderCursors?.[key] };
  }
  return { documents, load, forFolder };
}
