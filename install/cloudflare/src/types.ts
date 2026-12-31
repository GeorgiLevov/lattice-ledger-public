import type { SidebarOrder } from "./sidebarOrder";

export type Folder = {
  id: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type DocumentSummary = {
  id: string;
  folderId: string | null;
  title: string;
  icon: string | null;
  coverUrl?: string | null;
  createdAt: string;
  updatedAt: string;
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

export type PageSnapshot = {
  savedAt: string;
  title: string;
  icon?: string | null;
  coverUrl?: string | null;
  content: unknown[];
  markdown: string;
  plainText: string;
};

export type Workspace = {
  sidebarOrder?: SidebarOrder;
  folders: Folder[];
  documents: DocumentSummary[];
  welcomeId: string | null;
  nextCursor?: string;
  folderCursors?: Record<string, string>;
};

export type ApiKeyRecord = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};

export type StorageStatus = {
  backend: "r2" | "d1";
  r2Bound: boolean;
  maxUploadBytes: number;
  note: string;
};

export type AuthStatus = {
  setupRequired: boolean;
  authenticated: boolean;
  userId?: string;
  maxUploadBytes: number;
  storage?: StorageStatus;
  claimRequired?: boolean;
  setupClosed?: boolean;
};

export type ApiErrorBody = {
  error?: string;
  code?: string;
};
