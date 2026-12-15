import { createHash, createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { FakePrisma } from './fake-prisma.js';

/** A device as the apps see it: an Ed25519 key pair whose public half is the device id. */
export function makeDevice(db: FakePrisma, userId: string, kind: 'PHONE' | 'DESKTOP' = 'PHONE') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signPub = publicKey
    .export({ type: 'spki', format: 'der' })
    .subarray(-32)
    .toString('base64');
  const key = createPrivateKey(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const row = {
    id: randomUUID(),
    userId,
    kind,
    signPub,
    name: 'test',
    revokedAt: null as bigint | null,
    createdAt: 0n,
  };
  db.device.rows.push(row);
  const sign64 = (text: string) => sign(null, Buffer.from(text), key).toString('base64');
  return { row, signPub, sign: sign64 };
}
export type TestDevice = ReturnType<typeof makeDevice>;

export const sha256Hex = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export function signedHeaders(
  dev: TestDevice,
  method: string,
  path: string,
  body: Buffer = Buffer.alloc(0),
  over: { time?: string; nonce?: string } = {},
) {
  const time = over.time ?? new Date().toISOString();
  const nonce = over.nonce ?? randomUUID();
  const hash = sha256Hex(body);
  const text = `pb/http/v1|${method}|${path}|${time}|${nonce}|${hash}`;
  return {
    'X-PB-Device': dev.signPub,
    'X-PB-Time': time,
    'X-PB-Nonce': nonce,
    'X-PB-Content-Sha256': hash,
    'X-PB-Signature': dev.sign(text),
  };
}
