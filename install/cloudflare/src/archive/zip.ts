import { concat, crc32, u16, u32, utf8 } from "./bytes";

export type ZipEntry = { path: string; data: Uint8Array };

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MAX_ENTRIES = 20_000;
const MAX_NAME = 180;
const MAX_TOTAL = 512 * 1024 * 1024;

export function writeStoredZip(entries: ZipEntry[]): Uint8Array {
  return concat(writeStoredZipParts(entries));
}

export function writeStoredZipParts(entries: ZipEntry[]): Uint8Array[] {
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = utf8(entry.path);
    const crc = crc32(entry.data);
    const local = new Uint8Array(30 + name.byteLength);
    const localView = new DataView(local.buffer);
    u32(localView, 0, LOCAL);
    u16(localView, 4, 20);
    u16(localView, 6, 0);
    u16(localView, 8, 0);
    u16(localView, 10, 0);
    u16(localView, 12, 0);
    u32(localView, 14, crc);
    u32(localView, 18, entry.data.byteLength);
    u32(localView, 22, entry.data.byteLength);
    u16(localView, 26, name.byteLength);
    u16(localView, 28, 0);
    local.set(name, 30);
    parts.push(local, entry.data);

    const central = new Uint8Array(46 + name.byteLength);
    const centralView = new DataView(central.buffer);
    u32(centralView, 0, CENTRAL);
    u16(centralView, 4, 20);
    u16(centralView, 6, 20);
    u16(centralView, 8, 0);
    u16(centralView, 10, 0);
    u16(centralView, 12, 0);
    u16(centralView, 14, 0);
    u32(centralView, 16, crc);
    u32(centralView, 20, entry.data.byteLength);
    u32(centralView, 24, entry.data.byteLength);
    u16(centralView, 28, name.byteLength);
    u16(centralView, 30, 0);
    u16(centralView, 32, 0);
    u16(centralView, 34, 0);
    u16(centralView, 36, 0);
    u32(centralView, 38, 0);
    u32(centralView, 42, offset);
    central.set(name, 46);
    centrals.push(central);
    offset += local.byteLength + entry.data.byteLength;
  }
  const centralDir = concat(centrals);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  u32(endView, 0, END);
  u16(endView, 4, 0);
  u16(endView, 6, 0);
  u16(endView, 8, entries.length);
  u16(endView, 10, entries.length);
  u32(endView, 12, centralDir.byteLength);
  u32(endView, 16, offset);
  u16(endView, 20, 0);
  parts.push(centralDir, end);
  return parts;
}

export function readStoredZip(bytes: Uint8Array): ZipEntry[] {
  if (bytes.byteLength < 22) throw new Error("Archive is truncated");
  const end = findEnd(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  if (count > MAX_ENTRIES) throw new Error("Archive has too many entries");
  if (centralOffset + centralSize > end) throw new Error("Archive is truncated");
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let cursor = centralOffset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.byteLength) throw new Error("Archive is truncated");
    if (view.getUint32(cursor, true) !== CENTRAL) throw new Error("Archive directory is damaged");
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressed = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (nameLen === 0 || nameLen > MAX_NAME) throw new Error("Archive entry name is invalid");
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > bytes.byteLength) throw new Error("Archive is truncated");
    const path = new TextDecoder().decode(bytes.subarray(nameStart, nameEnd));
    assertSafePath(path);
    if (seen.has(path)) throw new Error("Archive has a duplicate path");
    seen.add(path);
    if (method !== 0) throw new Error("Archive entries must be stored without compression");
    if (compressed !== size) throw new Error("Archive entry size is invalid");
    if (localOffset + 30 > bytes.byteLength) throw new Error("Archive is truncated");
    if (view.getUint32(localOffset, true) !== LOCAL) throw new Error("Archive entry is damaged");
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtra = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtra;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.byteLength) throw new Error("Archive is truncated");
    const data = bytes.subarray(dataStart, dataEnd);
    if (crc32(data) !== crc) throw new Error("Archive entry failed its CRC check");
    total += size;
    if (total > MAX_TOTAL) throw new Error("Archive is too large");
    entries.push({ path, data });
    cursor = nameEnd + extraLen + commentLen;
  }
  return entries;
}

export function assertSafePath(path: string): void {
  if (!path || path.length > MAX_NAME) throw new Error("Archive path is invalid");
  if (path.includes("\\") || path.includes("\0") || path.startsWith("/") || /^[a-zA-Z]:/.test(path)) {
    throw new Error("Archive path is not allowed");
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("Archive path is not allowed");
  }
}

function findEnd(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let i = bytes.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === END) return i;
  }
  throw new Error("Archive is truncated");
}
