import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { WebSocket } from 'ws';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../../test/support/fake-prisma.js';
import {
  makeDevice,
  sha256Hex,
  signedHeaders,
  type TestDevice,
} from '../../test/support/client.js';
import { ChatModule } from './chat.module.js';
import { ChatService } from './chat.service.js';
import { wsText } from './chat.socket.js';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';

let app: INestApplication;
let db: FakePrisma;
let port: number;
let mediaDir: string;
let alice: TestDevice;
let bobPhone: TestDevice;
let bobDesktop: TestDevice;

const open: WebSocket[] = [];

/** A tiny client: collects frames, lets a test wait for the next one of a kind. */
async function connect(dev: TestDevice | null, { signIn = true } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/stream`);
  open.push(ws);
  const frames: any[] = [];
  const waiters: Array<{ pred: (f: any) => boolean; resolve: (f: any) => void }> = [];
  ws.on('message', (raw) => {
    const f = JSON.parse(raw.toString());
    frames.push(f);
    for (const w of [...waiters])
      if (w.pred(f)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(f);
      }
  });
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
  const next = (t: string) =>
    new Promise<any>((resolve, reject) => {
      const hit = frames.find((f) => f.t === t && !f.__taken);
      if (hit) {
        hit.__taken = true;
        return resolve(hit);
      }
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for ${t}; got ${JSON.stringify(frames)}`)),
        3000,
      );
      waiters.push({
        pred: (f) => f.t === t,
        resolve: (f) => {
          clearTimeout(timer);
          f.__taken = true;
          resolve(f);
        },
      });
    });
  const sendJson = (f: unknown) => ws.send(JSON.stringify(f));
  await new Promise((r) => ws.on('open', r));
  const challenge = await next('challenge');
  if (dev && signIn)
    sendJson({ t: 'auth', deviceId: dev.signPub, sig: dev.sign(wsText(challenge.nonce)) });
  return { ws, frames, next, sendJson, closed, challenge };
}

beforeEach(async () => {
  mediaDir = mkdtempSync(path.join(tmpdir(), 'pb-media-'));
  process.env.MEDIA_DIR = mediaDir;
  process.env.MAX_QUEUED_PER_DEVICE = '3';
  process.env.MEDIA_MAX_BYTES = '1000';
  process.env.MAX_PENDING_MEDIA_PER_DEVICE = '2';
  process.env.CALLS_ENABLED = 'false';
  db = new FakePrisma();
  db.addUser(ALICE);
  db.addUser(BOB);
  alice = makeDevice(db, ALICE);
  bobPhone = makeDevice(db, BOB, 'PHONE');
  bobDesktop = makeDevice(db, BOB, 'DESKTOP');
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      PrismaModule,
      ChatModule,
    ],
  })
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  app = moduleRef.createNestApplication();
  await app.listen(0);
  port = (app.getHttpServer().address() as { port: number }).port;
});

afterEach(async () => {
  for (const ws of open.splice(0)) ws.terminate();
  await app.close();
  rmSync(mediaDir, { recursive: true, force: true });
});

const envelopeFor = (dev: TestDevice, text = 'sealed') => ({
  deviceId: dev.signPub,
  envelope: text,
});

describe('stream: sign-in', () => {
  it('accepts a correctly signed challenge and marks the user online, then offline', async () => {
    const c = await connect(alice);
    const ready = await c.next('ready');
    expect(ready).toMatchObject({ userId: ALICE, queued: 0 });
    expect(db.user.rows.find((u) => u.id === ALICE)!.isActive).toBe(true);
    c.ws.close();
    await c.closed;
    await vi.waitFor(() => expect(db.user.rows.find((u) => u.id === ALICE)!.isActive).toBe(false));
  });

  it('rejects a wrong signature and closes with 4401', async () => {
    const c = await connect(null);
    c.sendJson({
      t: 'auth',
      deviceId: alice.signPub,
      sig: bobPhone.sign(wsText(c.challenge.nonce)),
    });
    expect(await c.next('error')).toMatchObject({ code: 'INVALID_SIGNATURE' });
    expect(await c.closed).toBe(4401);
  });

  it('rejects an unknown or removed device', async () => {
    alice.row.revokedAt = 1n;
    const c = await connect(alice);
    expect(await c.next('error')).toMatchObject({ code: 'INVALID_SIGNATURE' });
    expect(await c.closed).toBe(4401);
  });

  it('refuses any other frame before sign-in', async () => {
    const c = await connect(null);
    c.sendJson({ t: 'send', id: 'x', to: [] });
    expect(await c.next('error')).toMatchObject({ code: 'NOT_AUTHENTICATED' });
    expect(await c.closed).toBe(4401);
  });

  it('challenges are different per connection and cannot be reused', async () => {
    const a = await connect(null);
    const b = await connect(null);
    expect(a.challenge.nonce).not.toBe(b.challenge.nonce);
    // A signature for connection a's nonce does not work on connection b.
    b.sendJson({ t: 'auth', deviceId: alice.signPub, sig: alice.sign(wsText(a.challenge.nonce)) });
    expect(await b.next('error')).toMatchObject({ code: 'INVALID_SIGNATURE' });
  });
});

describe('stream: messages', () => {
  it('delivers live, then deletes on ack and tells the sender', async () => {
    const a = await connect(alice);
    const b = await connect(bobPhone);
    await a.next('ready');
    await b.next('ready');
    a.sendJson({ t: 'send', id: 'm1', to: [envelopeFor(bobPhone, 'hello')] });
    expect(await a.next('accepted')).toMatchObject({ id: 'm1' });
    const msg = await b.next('message');
    expect(msg).toMatchObject({ id: 'm1', from: alice.signPub, envelope: 'hello', media: [] });
    expect(msg.createdAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(db.envelope.rows).toHaveLength(1);
    b.sendJson({ t: 'ack', eid: msg.eid });
    expect(await a.next('delivered')).toMatchObject({ id: 'm1', deviceId: bobPhone.signPub });
    expect(db.envelope.rows).toHaveLength(0);
  });

  it('keeps messages for an offline device and delivers them in order when it connects', async () => {
    const a = await connect(alice);
    await a.next('ready');
    for (const id of ['m1', 'm2']) {
      a.sendJson({ t: 'send', id, to: [envelopeFor(bobPhone, id)] });
      await a.next('accepted');
      await new Promise((r) => setTimeout(r, 5));
    }
    const b = await connect(bobPhone);
    expect(await b.next('ready')).toMatchObject({ queued: 2 });
    expect((await b.next('message')).id).toBe('m1');
    expect((await b.next('message')).id).toBe('m2');
  });

  it('sends one envelope per device and each device acks its own', async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({
      t: 'send',
      id: 'm1',
      to: [envelopeFor(bobPhone, 'for phone'), envelopeFor(bobDesktop, 'for desktop')],
    });
    await a.next('accepted');
    expect(db.envelope.rows).toHaveLength(2);
    const d = await connect(bobDesktop);
    const msg = await d.next('message');
    expect(msg.envelope).toBe('for desktop');
    d.sendJson({ t: 'ack', eid: msg.eid });
    await a.next('delivered');
    expect(db.envelope.rows).toHaveLength(1);
    expect(db.envelope.rows[0].envelope).toBe('for phone');
  });

  it('is idempotent: repeating a message id stores nothing new', async () => {
    const a = await connect(alice);
    await a.next('ready');
    for (let i = 0; i < 2; i++) {
      a.sendJson({ t: 'send', id: 'dup', to: [envelopeFor(bobPhone)] });
      await a.next('accepted');
    }
    expect(db.envelope.rows).toHaveLength(1);
  });

  it('rejects all-or-nothing when one target is unknown', async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({
      t: 'send',
      id: 'x',
      to: [envelopeFor(bobPhone), { deviceId: 'A'.repeat(43) + '=', envelope: 'z' }],
    });
    const r = await a.next('rejected');
    expect(r).toMatchObject({ id: 'x', code: 'UNKNOWN_DEVICE', deviceIds: ['A'.repeat(43) + '='] });
    expect(db.envelope.rows).toHaveLength(0);
  });

  it('rejects when the recipient queue is full', async () => {
    const a = await connect(alice);
    await a.next('ready');
    for (const id of ['1', '2', '3']) {
      a.sendJson({ t: 'send', id, to: [envelopeFor(bobPhone)] });
      await a.next('accepted');
    }
    a.sendJson({ t: 'send', id: '4', to: [envelopeFor(bobPhone)] });
    expect(await a.next('rejected')).toMatchObject({ id: '4', code: 'QUEUE_FULL' });
  });

  it('rejects oversize envelopes, too many targets and malformed sends', async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({ t: 'send', id: 'big', to: [envelopeFor(bobPhone, 'x'.repeat(65_537))] });
    expect(await a.next('rejected')).toMatchObject({ code: 'TOO_LARGE' });
    a.sendJson({
      t: 'send',
      id: 'many',
      to: Array.from({ length: 51 }, () => envelopeFor(bobPhone)),
    });
    expect(await a.next('rejected')).toMatchObject({ code: 'TOO_MANY_TARGETS' });
    a.sendJson({ t: 'send', id: 5, to: 'nope' });
    expect(await a.next('rejected')).toMatchObject({ code: 'BAD_FRAME' });
  });

  it('answers ping, reports malformed JSON and rate limits a flood', async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({ t: 'ping' });
    await a.next('pong');
    a.ws.send('not json');
    expect(await a.next('error')).toMatchObject({ code: 'BAD_FRAME' });
    for (let i = 0; i < 40; i++) a.sendJson({ t: 'ping' });
    expect(await a.next('error')).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it("ignores an ack for someone else's envelope", async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({ t: 'send', id: 'm', to: [envelopeFor(bobPhone)] });
    await a.next('accepted');
    const eid = db.envelope.rows[0].id;
    a.sendJson({ t: 'ack', eid });
    a.sendJson({ t: 'ping' });
    await a.next('pong');
    expect(db.envelope.rows).toHaveLength(1);
  });
});

describe('stream: call signals (off by default)', () => {
  it('says calls are disabled', async () => {
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({ t: 'signal', to: bobPhone.signPub, payload: 'x' });
    expect(await a.next('error')).toMatchObject({ code: 'CALLS_DISABLED' });
  });

  it('relays when enabled and reports an offline target', async () => {
    process.env.CALLS_ENABLED = 'true';
    const a = await connect(alice);
    const b = await connect(bobPhone);
    await a.next('ready');
    await b.next('ready');
    a.sendJson({ t: 'signal', to: bobPhone.signPub, payload: 'offer' });
    expect(await b.next('signal')).toMatchObject({ from: alice.signPub, payload: 'offer' });
    a.sendJson({ t: 'signal', to: bobDesktop.signPub, payload: 'offer' });
    expect(await a.next('signal-failed')).toMatchObject({ to: bobDesktop.signPub });
  });
});

describe('media over HTTP', () => {
  const upload = (dev: TestDevice, body: Buffer, headers: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .post('/v1/media')
      .set(signedHeaders(dev, 'POST', '/v1/media', body))
      .set('Content-Type', 'application/octet-stream')
      .set(headers)
      .send(body);

  it('stores ciphertext, hands it to the recipient, and deletes it after the ack', async () => {
    const bytes = Buffer.from('ciphertext bytes');
    const up = await upload(alice, bytes);
    expect(up.status).toBe(201);
    const mediaId = up.body.data.mediaId as string;
    expect(up.body.data.size).toBe(bytes.length);
    expect(up.body.data.expiresAt).toMatch(/Z$/);
    expect(readdirSync(mediaDir)).toEqual([mediaId]);

    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({
      t: 'send',
      id: 'pic',
      to: [envelopeFor(bobPhone, 'key inside')],
      media: [mediaId],
    });
    await a.next('accepted');

    // Only the uploader and a device with a waiting envelope can read it.
    const get = (dev: TestDevice) =>
      request(app.getHttpServer())
        .get(`/v1/media/${mediaId}`)
        .set(signedHeaders(dev, 'GET', `/v1/media/${mediaId}`));
    expect((await get(bobDesktop)).status).toBe(404);
    const got = await get(bobPhone)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(got.status).toBe(200);
    expect(Buffer.from(got.body).equals(bytes)).toBe(true);

    const b = await connect(bobPhone);
    const msg = await b.next('message');
    expect(msg.media).toEqual([mediaId]);
    b.sendJson({ t: 'ack', eid: msg.eid });
    await a.next('delivered');
    expect(readdirSync(mediaDir)).toEqual([]);
    expect(db.media.rows).toHaveLength(0);
  });

  it('keeps the file until every device has acked', async () => {
    const up = await upload(alice, Buffer.from('shared'));
    const mediaId = up.body.data.mediaId as string;
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({
      t: 'send',
      id: 'pic',
      to: [envelopeFor(bobPhone), envelopeFor(bobDesktop)],
      media: [mediaId],
    });
    await a.next('accepted');
    const p = await connect(bobPhone);
    const m = await p.next('message');
    p.sendJson({ t: 'ack', eid: m.eid });
    await a.next('delivered');
    expect(readdirSync(mediaDir)).toEqual([mediaId]);
    const d = await connect(bobDesktop);
    const m2 = await d.next('message');
    d.sendJson({ t: 'ack', eid: m2.eid });
    await a.next('delivered');
    expect(readdirSync(mediaDir)).toEqual([]);
  });

  it('rejects wrong content type, wrong checksum and too-large uploads without leaving files', async () => {
    expect((await upload(alice, Buffer.from('x'), { 'Content-Type': 'text/plain' })).status).toBe(
      415,
    );
    const bytes = Buffer.from('hello');
    const bad = await request(app.getHttpServer())
      .post('/v1/media')
      .set({
        ...signedHeaders(alice, 'POST', '/v1/media', bytes),
        'X-PB-Content-Sha256': sha256Hex('other'),
      })
      .set('Content-Type', 'application/octet-stream')
      .send(bytes);
    expect(bad.status).toBe(403); // the signature covers the claimed hash, so a changed claim fails first
    const wrongBody = Buffer.from('hello');
    const mismatch = await request(app.getHttpServer())
      .post('/v1/media')
      .set(signedHeaders(alice, 'POST', '/v1/media', Buffer.from('different')))
      .set('Content-Type', 'application/octet-stream')
      .send(wrongBody);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe('MEDIA_HASH_MISMATCH');
    const big = Buffer.alloc(1001, 1);
    expect((await upload(alice, big)).status).toBe(413);
    expect(readdirSync(mediaDir)).toEqual([]);
    expect(db.media.rows).toHaveLength(0);
  });

  it('limits unsent uploads per device', async () => {
    expect((await upload(alice, Buffer.from('1'))).status).toBe(201);
    expect((await upload(alice, Buffer.from('2'))).status).toBe(201);
    expect((await upload(alice, Buffer.from('3'))).status).toBe(429);
  });

  it("will not attach someone else's upload to a message", async () => {
    const up = await upload(bobPhone, Buffer.from('bobs'));
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({
      t: 'send',
      id: 'steal',
      to: [envelopeFor(bobDesktop)],
      media: [up.body.data.mediaId],
    });
    expect(await a.next('rejected')).toMatchObject({ code: 'MEDIA_NOT_FOUND' });
  });

  it('sweeps expired envelopes and abandoned uploads', async () => {
    const up = await upload(alice, Buffer.from('abandoned'));
    const a = await connect(alice);
    await a.next('ready');
    a.sendJson({ t: 'send', id: 'old', to: [envelopeFor(bobPhone)] });
    await a.next('accepted');
    db.envelope.rows[0].expiresAt = 1n;
    db.media.rows[0].expiresAt = 1n;
    await app.get(ChatService).sweep();
    expect(db.envelope.rows).toHaveLength(0);
    expect(db.media.rows).toHaveLength(0);
    expect(readdirSync(mediaDir)).toEqual([]);
    expect(up.body.data.mediaId).toBeTruthy();
  });
});

describe('signed requests', () => {
  const get = (headers: Record<string, string>) =>
    request(app.getHttpServer()).get('/v1/calls/ice').set(headers);

  it('refuses missing headers, bad signatures, stale times and replays', async () => {
    expect((await get({})).body.code).toBe('NOT_AUTHENTICATED');
    const ok = signedHeaders(alice, 'GET', '/v1/calls/ice');
    expect((await get({ ...ok, 'X-PB-Signature': bobPhone.sign('x') })).body.code).toBe(
      'INVALID_SIGNATURE',
    );
    const old = signedHeaders(alice, 'GET', '/v1/calls/ice', undefined, {
      time: new Date(Date.now() - 6 * 60_000).toISOString(),
    });
    expect((await get(old)).body.code).toBe('STALE_REQUEST');
    const first = await get(ok);
    expect(first.body.code).toBe('CALLS_DISABLED'); // signed fine, flag is off
    const replay = await get(ok);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('REPLAYED_REQUEST');
  });

  it('a signature for one path does not work for another', async () => {
    const h = signedHeaders(alice, 'GET', '/v1/media/x');
    expect((await get(h)).body.code).toBe('INVALID_SIGNATURE');
  });

  it('returns ice servers with time-limited TURN credentials when enabled', async () => {
    process.env.CALLS_ENABLED = 'true';
    process.env.STUN_URLS = 'stun:turn.example.org:3478';
    process.env.TURN_URLS = 'turn:turn.example.org:3478?transport=udp';
    process.env.TURN_SECRET = 'secret';
    const res = await get(signedHeaders(alice, 'GET', '/v1/calls/ice'));
    expect(res.status).toBe(200);
    const [stun, turn] = res.body.data.iceServers;
    expect(stun.urls).toEqual(['stun:turn.example.org:3478']);
    expect(turn.username).toMatch(new RegExp(`^\\d+:${ALICE}$`));
    expect(turn.credential).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});
