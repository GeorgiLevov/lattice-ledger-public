export type Block = {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: Block[];
};

export type InlineText = {
  type: "text";
  text: string;
  styles?: Record<string, boolean | string>;
};

export type InlineLink = {
  type: "link";
  href: string;
  content: Inline[];
};

export type PageLinkInline = {
  type: "pageLink";
  props: {
    documentId: string;
    title: string;
  };
};

export type TableCell = {
  type: "tableCell";
  props?: Record<string, unknown>;
  content?: unknown;
};

export type Inline = InlineText | InlineLink | PageLinkInline | TableCell;

export type FolderRow = {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  icon: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type DocumentRow = {
  id: string;
  user_id: string;
  folder_id: string | null;
  title: string;
  icon: string | null;
  cover_url: string | null;
  content_json: string;
  markdown: string;
  plain_text: string;
  created_at: string;
  updated_at: string;
};

export type DocumentSummary = {
  id: string;
  folderId: string | null;
  title: string;
  icon: string | null;
  coverUrl?: string | null;
  updatedAt: string;
  createdAt: string;
};

export type DocumentLink = {
  id: string;
  title: string;
  icon: string | null;
};

export type DocumentRecord = DocumentSummary & {
  content: unknown[];
  markdown: string;
  plainText: string;
  links: DocumentLink[];
  backlinks: DocumentLink[];
};

export type DocumentCreateInput = {
  title?: string;
  icon?: string | null;
  coverUrl?: string | null;
  folderId?: string | null;
  content?: Block[];
  markdown?: string;
};

export type DocumentUpdateInput = {
  title?: string;
  icon?: string | null;
  coverUrl?: string | null;
  folderId?: string | null;
  content?: Block[];
  markdown?: string;
  plainText?: string;
  expectedUpdatedAt?: string;
  force?: boolean;
};

export type FolderCreateInput = {
  name?: string;
  parentId?: string | null;
};

export type FolderUpdateInput = {
  name?: string;
  parentId?: string | null;
};

export type UserRow = {
  id: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
};

export type SessionRow = {
  id: string;
  user_id: string;
  expires_at: string;
  created_at: string;
};

export type ApiKeyRow = {
  id: string;
  user_id: string;
  name: string;
  key_hash: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
};

export type LoginAttemptRow = {
  id: string;
  key: string;
  attempted_at: string;
  success: number;
};

export type AssetRow = {
  id: string;
  user_id: string;
  document_id: string | null;
  filename: string;
  content_type: string;
  size: number;
  storage: StorageBackend;
  data: ArrayBuffer | number[] | null;
  created_at: string;
};

export type DocumentLinkRow = {
  from_id: string;
  to_id: string;
};

export type MetaRow = {
  key: string;
  value: string;
};

export type AuthUser = {
  id: string;
  via: "session" | "api_key";
};

export type StorageBackend = "r2" | "d1";

export type StorageStatus = {
  backend: StorageBackend;
  r2Bound: boolean;
  maxUploadBytes: number;
  note: string;
};

export type AssetFile = {
  body: BodyInit;
  contentType: string;
  filename: string;
};

export type StoredAsset = {
  id: string;
  url: string;
  contentType: string;
  size: number;
  filename: string;
  storage: StorageBackend;
};

/**
 * Production bindings from wrangler.jsonc / generated Env.
 * FILES is required because Flint Plane binds the R2 bucket.
 */
export type ProductionEnv = Omit<Env, "FILES"> & {
  FILES: R2Bucket;
};

/**
 * Runtime env for production and temporary preview.
 * Preview (wrangler.preview.jsonc) has no R2 binding, so FILES stays optional.
 * Callers must check env.FILES before using the bucket.
 */
export type AppEnv = Omit<Env, "FILES" | "OAUTH_KV" | "MCP_RESOURCE"> & {
  FILES?: R2Bucket;
  OAUTH_KV?: KVNamespace;
  MCP_RESOURCE?: string;
  SETUP_MODE?: string;
  SETUP_CLAIM_SECRET?: string;
  HEALTH_PROBE_SECRET?: string;
};

export type AppEnvWithFiles = AppEnv & {
  FILES: R2Bucket;
};

export function hasFilesBinding(env: AppEnv): env is AppEnvWithFiles {
  return env.FILES != null;
}
