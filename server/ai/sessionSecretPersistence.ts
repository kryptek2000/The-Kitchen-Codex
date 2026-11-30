/**
 * Encrypted-at-rest desktop storage for BYOK provider credentials.
 *
 * The Electron main process owns the OS-keyring-protected 32-byte key. The
 * server child receives that key only through its process environment, uses it
 * to AES-256-GCM encrypt a small local record, and then removes the key from
 * its own environment. The file contains ciphertext only and is never exposed
 * to the renderer, SHISO, logs, settings, or the Vault.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SESSION_SECRET_STORE_ENV = "TKC_SESSION_SECRET_STORE";
export const SESSION_SECRET_KEY_ENV = "TKC_SESSION_SECRET_KEY";
const AAD = Buffer.from("tkc-session-secrets-v1", "utf8");
const MAX_STORE_BYTES = 256 * 1024;
const ENVELOPE_VERSION = 1;

export interface PersistedSessionSecret {
  readonly secret: string;
  readonly version: string;
  readonly createdAt: number;
}

export interface SessionSecretPersistence {
  load(): Record<string, PersistedSessionSecret>;
  save(entries: Record<string, PersistedSessionSecret>): void;
  clear(): void;
  readonly filePath: string;
}

export class SessionSecretPersistenceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SessionSecretPersistenceError";
    this.code = code;
  }
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new SessionSecretPersistenceError("STORE_PATH_UNSAFE", "The secure credential directory is not a real directory.");
  }
  fs.chmodSync(dir, 0o700);
}

function atomicWrite(file: string, bytes: Buffer): void {
  const dir = path.dirname(file);
  ensurePrivateDir(dir);
  const temp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(temp, "wx", 0o600);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* best effort */ }
    }
    try { fs.unlinkSync(temp); } catch { /* best effort */ }
    throw error;
  }
}

function readPrivateFile(file: string): Buffer {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new SessionSecretPersistenceError("STORE_PATH_UNSAFE", "The secure credential file is not a regular file.");
  }
  if (stat.size > MAX_STORE_BYTES) {
    throw new SessionSecretPersistenceError("STORE_TOO_LARGE", "The secure credential file is too large.");
  }
  return fs.readFileSync(file);
}

/**
 * Builds the store only for the explicit desktop environment. An invalid key,
 * path outside the app user-data directory, or missing variables disables
 * persistence; the server then retains its session-only behavior. No plaintext
 * fallback exists.
 */
export function createSessionSecretPersistenceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SessionSecretPersistence | null {
  const keyHex = typeof env[SESSION_SECRET_KEY_ENV] === "string" ? env[SESSION_SECRET_KEY_ENV].trim() : "";
  const file = typeof env[SESSION_SECRET_STORE_ENV] === "string" ? env[SESSION_SECRET_STORE_ENV].trim() : "";
  const userData = typeof env.TKC_DESKTOP_USER_DATA === "string" ? env.TKC_DESKTOP_USER_DATA.trim() : "";
  if (!/^[0-9a-f]{64}$/i.test(keyHex) || !file || !userData) return null;
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) return null;
  const root = path.resolve(userData);
  const target = path.resolve(file);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;

  const encrypt = (plaintext: string): Buffer => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(AAD);
    const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return Buffer.from(JSON.stringify({
      version: ENVELOPE_VERSION,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    }), "utf8");
  };

  const decrypt = (raw: Buffer): string => {
    let envelope: Record<string, unknown>;
    try {
      envelope = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch {
      throw new SessionSecretPersistenceError("STORE_CORRUPT", "The secure credential file is not valid.");
    }
    if (!envelope || envelope.version !== ENVELOPE_VERSION ||
        typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.data !== "string") {
      throw new SessionSecretPersistenceError("STORE_CORRUPT", "The secure credential file is malformed.");
    }
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      return Buffer.concat([
        decipher.update(Buffer.from(envelope.data, "base64")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new SessionSecretPersistenceError("STORE_CORRUPT", "The secure credential file could not be authenticated.");
    }
  };

  return {
    filePath: target,
    load() {
      if (!fs.existsSync(target)) return {};
      const parsed = JSON.parse(decrypt(readPrivateFile(target))) as { version?: unknown; entries?: unknown };
      if (!parsed || parsed.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) {
        throw new SessionSecretPersistenceError("STORE_CORRUPT", "The secure credential payload is malformed.");
      }
      const entries: Record<string, PersistedSessionSecret> = {};
      for (const [providerId, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const row = value as Record<string, unknown>;
        if (typeof row.secret !== "string" || !row.secret || row.secret.length > 4096) continue;
        if (typeof row.version !== "string" || !row.version) continue;
        const createdAt = typeof row.createdAt === "number" && Number.isFinite(row.createdAt) ? row.createdAt : Date.now();
        entries[providerId] = { secret: row.secret, version: row.version, createdAt };
      }
      return entries;
    },
    save(entries) {
      atomicWrite(target, encrypt(JSON.stringify({ version: 1, entries })));
    },
    clear() {
      try {
        fs.unlinkSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
    },
  };
}
