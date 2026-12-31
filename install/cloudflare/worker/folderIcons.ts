export const FOLDER_ICON_IDS = [
  "folder-home",
  "folder-health",
  "folder-food",
  "folder-travel",
  "folder-money",
  "folder-work",
  "folder-study",
  "folder-family",
  "folder-pets",
  "folder-garden",
  "folder-fitness",
  "folder-music",
  "folder-art",
  "folder-reading",
  "folder-games",
  "folder-photos",
  "folder-weather",
  "folder-shopping",
  "folder-transit",
  "folder-ideas",
] as const;

export type FolderIconId = (typeof FOLDER_ICON_IDS)[number];

const FOLDER_ICON_SET = new Set<string>(FOLDER_ICON_IDS);

export function isFolderIconId(value: string): value is FolderIconId {
  return FOLDER_ICON_SET.has(value);
}
