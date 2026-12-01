import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const CURRENT_KEY_VERSION = 1;

/**
 * Resolves the 32-byte master encryption key from `CREDENTIALS_ENCRYPTION_KEY`.
 * Accepts either a 64-char hex string or a base64-encoded 32-byte value.
 * Fails fast if missing or invalid — never silently falls back to plaintext.
 */
function resolveMasterKey(overrideKey?: string): Buffer {
  const raw = (overrideKey ?? process.env.CREDENTIALS_ENCRYPTION_KEY ?? "").trim();
  if (!raw) {
    throw new Error(
      "Server configuration error: CREDENTIALS_ENCRYPTION_KEY is required to encrypt or decrypt integration secrets."
    );
  }

  let keyBuf: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    keyBuf = Buffer.from(raw, "hex");
  } else {
    keyBuf = Buffer.from(raw, "base64");
  }

  if (keyBuf.length !== 32) {
    throw new Error(
      "Server configuration error: CREDENTIALS_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars or 44-char base64)."
    );
  }

  return keyBuf;
}

/**
 * Encrypts a secret string using AES-256-GCM.
 * Format: `<iv_base64>:<authTag_base64>:<ciphertext_base64>`.
 */
export function encryptSecret(
  plaintext: string,
  overrideKey?: string
): { ciphertext: string; keyVersion: number } {
  const key = resolveMasterKey(overrideKey);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: `${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`,
    keyVersion: CURRENT_KEY_VERSION,
  };
}

/**
 * Decrypts an AES-256-GCM payload produced by `encryptSecret`.
 */
export function decryptSecret(payload: string, overrideKey?: string): string {
  const key = resolveMasterKey(overrideKey);
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted secret format.");
  }

  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64!, "base64");
  const authTag = Buffer.from(tagB64!, "base64");
  const ciphertext = Buffer.from(dataB64!, "base64");

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error("Corrupted encrypted secret parameters.");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
