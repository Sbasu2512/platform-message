import { createPublicKey, verify } from 'node:crypto';

// DER prefix that turns a raw 32-byte Ed25519 public key into a key Node can use.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const STANDARD_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Decodes standard base64 and checks the length; returns null when it is not exactly `bytes` long. */
export function decodeBase64(value: unknown, bytes: number): Buffer | null {
  if (typeof value !== 'string' || !STANDARD_BASE64.test(value)) return null;
  const raw = Buffer.from(value, 'base64');
  return raw.length === bytes && raw.toString('base64') === value ? raw : null;
}

/** Verifies an Ed25519 signature made by the apps (all values are standard base64; the message is UTF-8 text). */
export function verifyEd25519(
  publicKeyBase64: string,
  message: string,
  signatureBase64: string,
): boolean {
  const publicKey = decodeBase64(publicKeyBase64, 32);
  const signature = decodeBase64(signatureBase64, 64);
  if (!publicKey || !signature) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, publicKey]),
      format: 'der',
      type: 'spki',
    });
    return verify(null, Buffer.from(message, 'utf8'), key, signature);
  } catch {
    return false;
  }
}
