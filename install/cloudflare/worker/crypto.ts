const encoder = new TextEncoder();

/** Workers Web Crypto rejects PBKDF2 above 100000 iterations. */
export const PBKDF2_ITERATIONS = 100_000;
export const PBKDF2_MAX_ITERATIONS = 100_000;
/**
 * Accept the previous 12,000-iteration Worker hashes so a successful login
 * can rehash them to the current 100,000-iteration target.
 */
const PBKDF2_MIN_VERIFY_ITERATIONS = 12_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return bytesToHex(buffer);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await deriveBits(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(bits)}`;
}

export function passwordNeedsRehash(stored: string): boolean {
  const iterations = readPbkdf2Iterations(stored);
  return iterations === null || iterations < PBKDF2_ITERATIONS;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePbkdf2(stored);
  if (!parsed) return false;
  const actual = await deriveBits(password, parsed.salt, parsed.iterations);
  return timingSafeEqual(actual, parsed.hash);
}

function parsePbkdf2(stored: string): { iterations: number; salt: Uint8Array; hash: Uint8Array } | null {
  const [scheme, iterationText, saltText, hashText] = stored.split("$");
  if (scheme !== "pbkdf2" || !iterationText || !saltText || !hashText) return null;
  const iterations = Number(iterationText);
  if (!Number.isInteger(iterations)) return null;
  if (iterations < PBKDF2_MIN_VERIFY_ITERATIONS || iterations > PBKDF2_MAX_ITERATIONS) return null;
  try {
    return { iterations, salt: base64ToBytes(saltText), hash: base64ToBytes(hashText) };
  } catch {
    return null;
  }
}

function readPbkdf2Iterations(stored: string): number | null {
  const [scheme, iterationText] = stored.split("$");
  if (scheme !== "pbkdf2" || !iterationText) return null;
  const iterations = Number(iterationText);
  return Number.isInteger(iterations) ? iterations : null;
}

async function deriveBits(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function timingSafeEqual(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", a),
    crypto.subtle.digest("SHA-256", b),
  ]);
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  if (typeof crypto.subtle.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(leftBytes, rightBytes);
  }
  let diff = leftBytes.byteLength === rightBytes.byteLength ? 0 : 1;
  const length = Math.max(leftBytes.byteLength, rightBytes.byteLength);
  for (let i = 0; i < length; i += 1) {
    diff |= (leftBytes[i] ?? 0) ^ (rightBytes[i] ?? 0);
  }
  return diff === 0;
}

export async function hashesEqual(leftHex: string, rightHex: string): Promise<boolean> {
  return timingSafeEqual(encoder.encode(leftHex), encoder.encode(rightHex));
}
