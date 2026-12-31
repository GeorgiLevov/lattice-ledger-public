import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createDocument,
  createFolder,
  deleteDocument,
  deleteFolder,
  getDocument,
  listDocuments,
  listFolders,
  searchDocuments,
  serializeFolder,
  updateDocument,
  updateFolder,
  workspaceSnapshot,
} from "./store";
import { storageStatus } from "./assets";
import { toolsForAccess, type NotebookAccess } from "./oauthClients";
import type { AppEnv } from "./types";

const TITLE_MAX = 200;
const MARKDOWN_MAX = 200_000;
const QUERY_MAX = 200;
const ID_MIN = 36;
const ID_MAX = 80;
const ICON_MAX = 32;

const idSchema = z.string().min(ID_MIN).max(ID_MAX);
const optionalFolderIdSchema = z.string().max(ID_MAX).nullable().optional();
const titleSchema = z.string().max(TITLE_MAX);
const markdownSchema = z.string().max(MARKDOWN_MAX);
const querySchema = z.string().max(QUERY_MAX);
const iconSchema = z.string().max(ICON_MAX);

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function createLatticeLedgerMcpHandler(env: AppEnv, userId: string, access: NotebookAccess = "full") {
  return createMcpHandler(
    () => {
      const server = new McpServer({
        name: "lattice-ledger",
        version: "1.0.0",
      });
      const allowed = toolsForAccess(access);
      const register = server.registerTool.bind(server);
      server.registerTool = ((name: string, ...rest: unknown[]) => {
        if (allowed.has(name)) return register(name as never, ...(rest as [never, never]));
        return undefined;
      }) as typeof server.registerTool;

      server.registerTool(
        "get_workspace",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description: "List folders and documents in the Lattice Ledger workspace.",
        },
        async () => textResult(await workspaceSnapshot(env.DB, userId)),
      );

      server.registerTool(
        "get_storage_status",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description:
            "Report whether uploads use R2 or the D1 fallback, plus the current size limit (8 MB on R2, 1.5 MB on D1).",
        },
        async () => textResult(await storageStatus(env)),
      );

      server.registerTool(
        "search_documents",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description: "Search documents by title or body text.",
          inputSchema: z.object({ query: querySchema }),
        },
        async ({ query }) => textResult({ results: await searchDocuments(env.DB, userId, query) }),
      );

      server.registerTool(
        "list_folders",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description: "List all folders.",
        },
        async () => textResult({ folders: (await listFolders(env.DB, userId)).map(serializeFolder) }),
      );

      server.registerTool(
        "create_folder",
        {
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          description: "Create a folder. parentId and icon are optional.",
          inputSchema: z.object({
            name: titleSchema,
            parentId: idSchema.nullable().optional(),
            icon: z.string().max(32).nullable().optional(),
          }),
        },
        async ({ name, parentId, icon }) =>
          textResult({ folder: serializeFolder(await createFolder(env.DB, userId, { name, parentId, icon })) }),
      );

      server.registerTool(
        "update_folder",
        {
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          description: "Rename, move, or set the icon for a folder.",
          inputSchema: z.object({
            id: idSchema,
            name: titleSchema.optional(),
            parentId: idSchema.nullable().optional(),
            icon: z.string().max(32).nullable().optional(),
          }),
        },
        async ({ id, name, parentId, icon }) =>
          textResult({ folder: serializeFolder(await updateFolder(env.DB, userId, id, { name, parentId, icon })) }),
      );

      server.registerTool(
        "delete_folder",
        {
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          description: "Delete a folder. Documents in it move to the workspace root.",
          inputSchema: z.object({ id: idSchema }),
        },
        async ({ id }) => {
          await deleteFolder(env.DB, userId, id);
          return textResult({ ok: true });
        },
      );

      server.registerTool(
        "list_documents",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description: "List documents. Optionally filter by folderId.",
          inputSchema: z.object({ folderId: optionalFolderIdSchema }),
        },
        async ({ folderId }) =>
          textResult({
            documents: await listDocuments(env.DB, userId, folderId === undefined ? undefined : folderId),
          }),
      );

      server.registerTool(
        "get_document",
        {
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
          description: "Read a document, including Markdown, blocks, links, and backlinks.",
          inputSchema: z.object({ id: idSchema }),
        },
        async ({ id }) => textResult({ document: await getDocument(env.DB, userId, id) }),
      );

      server.registerTool(
        "create_document",
        {
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          description: "Create a document from Markdown. folderId is optional.",
          inputSchema: z.object({
            title: titleSchema.optional(),
            markdown: markdownSchema.optional(),
            folderId: optionalFolderIdSchema,
            icon: iconSchema.nullable().optional(),
          }),
        },
        async (input) => textResult({ document: await createDocument(env.DB, userId, input) }),
      );

      server.registerTool(
        "update_document",
        {
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          description:
            "Update a document title, folder, or Markdown body. Markdown is converted on the server into rich blocks, including callouts, columns, and toggles. Pass expectedUpdatedAt from get_document.updatedAt. Set force to true only to overwrite without that check.",
          inputSchema: z.object({
            id: idSchema,
            title: titleSchema.optional(),
            markdown: markdownSchema.optional(),
            folderId: optionalFolderIdSchema,
            icon: iconSchema.nullable().optional(),
            expectedUpdatedAt: z.string().max(40).optional(),
            force: z.boolean().optional(),
          }),
        },
        async ({ id, ...input }) => textResult({ document: await updateDocument(env.DB, userId, id, input) }),
      );

      server.registerTool(
        "delete_document",
        {
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          description: "Delete a document.",
          inputSchema: z.object({ id: idSchema }),
        },
        async ({ id }) => {
          await deleteDocument(env, userId, id);
          return textResult({ ok: true });
        },
      );

      return server;
    },
    {
      route: "/mcp",
      authContext: { props: { userId } },
    },
  );
}
