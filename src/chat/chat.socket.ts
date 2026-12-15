import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Device } from '../generated/prisma/client.js';
import type { ErrorCode } from '../common/types.js';
import { verifyEd25519 } from '../common/utils/ed25519.util.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';
import { UserService } from '../user/users.service.js';
import { ChatService, type Delivery, type QueuedMessage } from './chat.service.js';
import { ChatSettings, MAX_ENVELOPE_CHARS, MAX_SIGNAL_CHARS } from './chat.settings.js';

export const STREAM_PATH = '/v1/stream';
export const wsText = (nonce: string): string => `pb/ws/v1|${nonce}`;
const CHALLENGE_MS = 60_000;
const PING_MS = 25_000;
const IDLE_MS = 70_000;
const BUCKET_FRAMES = 30;
const BUCKET_WINDOW_MS = 10_000;
// A message can carry up to 50 envelopes; leave room for the wrapper.
const MAX_FRAME_BYTES = 50 * MAX_ENVELOPE_CHARS + 4096;

type Conn = {
  ws: WebSocket;
  nonce: string;
  nonceAt: number;
  device?: Device;
  sent: Set<string>;
  tokens: number;
  refilled: number;
  lastSeen: number;
};

/** The realtime side: authenticates devices, pushes queued and live messages, relays call signals. */
@Injectable()
export class ChatSocketServer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(ChatSocketServer.name);
  private wss?: WebSocketServer;
  private timer?: NodeJS.Timeout;
  private onUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  private readonly byDevice = new Map<string, Set<Conn>>();
  private readonly perUser = new Map<string, number>();

  constructor(
    private readonly adapter: HttpAdapterHost,
    private readonly chat: ChatService,
    private readonly users: UserService,
    private readonly settings: ChatSettings,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapter.httpAdapter.getHttpServer();
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
    this.onUpgrade = (req, socket, head) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== STREAM_PATH) return; // other upgrade handlers (if any) deal with it; otherwise it just times out
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
    };
    server.on('upgrade', this.onUpgrade);
    this.timer = setInterval(() => this.heartbeat(), PING_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.onUpgrade) this.adapter.httpAdapter.getHttpServer().off('upgrade', this.onUpgrade);
    for (const set of this.byDevice.values()) for (const c of set) c.ws.terminate();
    this.wss?.close();
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const set of this.byDevice.values()) this.pingAll(set, now);
    for (const ws of this.wss?.clients ?? []) {
      const conn = this.pending.get(ws);
      if (conn && now - conn.nonceAt > CHALLENGE_MS) this.reject(conn, 'NOT_AUTHENTICATED');
    }
  }
  private readonly pending = new Map<WebSocket, Conn>();

  private pingAll(set: Set<Conn>, now: number): void {
    for (const c of set) {
      if (now - c.lastSeen > IDLE_MS) c.ws.terminate();
      else if (c.ws.readyState === WebSocket.OPEN) c.ws.ping();
    }
  }

  private send(ws: WebSocket, frame: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  }

  private reject(conn: Conn, code: ErrorCode): void {
    this.send(conn.ws, { t: 'error', code });
    conn.ws.close(4401, code);
  }

  private accept(ws: WebSocket): void {
    const now = Date.now();
    const conn: Conn = {
      ws,
      nonce: randomBytes(32).toString('base64'),
      nonceAt: now,
      sent: new Set(),
      tokens: BUCKET_FRAMES,
      refilled: now,
      lastSeen: now,
    };
    this.pending.set(ws, conn);
    ws.on('pong', () => (conn.lastSeen = Date.now()));
    ws.on('close', () => void this.dropped(conn));
    ws.on('error', () => ws.terminate());
    // Messages are handled one at a time per connection, so order is kept.
    let chain: Promise<void> = Promise.resolve();
    ws.on('message', (raw: Buffer) => {
      conn.lastSeen = Date.now();
      chain = chain.then(() => this.frame(conn, raw)).catch((e) => this.log.error(e));
    });
    this.send(ws, { t: 'challenge', nonce: conn.nonce });
  }

  private async frame(conn: Conn, raw: Buffer): Promise<void> {
    const now = Date.now();
    conn.tokens = Math.min(
      BUCKET_FRAMES,
      conn.tokens + ((now - conn.refilled) / BUCKET_WINDOW_MS) * BUCKET_FRAMES,
    );
    conn.refilled = now;
    if (conn.tokens < 1) return this.send(conn.ws, { t: 'error', code: 'RATE_LIMITED' });
    conn.tokens -= 1;

    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'));
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof (parsed as { t?: unknown }).t !== 'string'
      )
        throw new Error();
      msg = parsed as Record<string, unknown>;
    } catch {
      return this.send(conn.ws, { t: 'error', code: 'BAD_FRAME' });
    }

    if (msg.t === 'ping') return this.send(conn.ws, { t: 'pong' });

    if (!conn.device) {
      if (msg.t !== 'auth') return this.reject(conn, 'NOT_AUTHENTICATED');
      return this.authenticate(conn, msg);
    }
    const device = conn.device;

    switch (msg.t) {
      case 'send': {
        const id = typeof msg.id === 'string' ? msg.id : undefined;
        const result = await this.chat.send(device, { id: msg.id, to: msg.to, media: msg.media });
        if (!result.success) {
          return this.send(conn.ws, {
            t: 'rejected',
            id,
            code: result.code,
            ...(result.data ? (result.data as object) : {}),
          });
        }
        this.send(conn.ws, { t: 'accepted', id });
        for (const d of (result.data as { deliveries: Delivery[] }).deliveries)
          this.push(d.recipientSignPub, d);
        return;
      }
      case 'ack': {
        const done = await this.chat.ack(device, msg.eid);
        if (done)
          for (const c of this.byDevice.get(done.senderSignPub) ?? [])
            this.send(c.ws, { t: 'delivered', id: done.clientId, deviceId: device.signPub });
        return;
      }
      case 'signal': {
        if (!this.settings.callsEnabled)
          return this.send(conn.ws, { t: 'error', code: 'CALLS_DISABLED' });
        if (typeof msg.to !== 'string' || typeof msg.payload !== 'string')
          return this.send(conn.ws, { t: 'error', code: 'BAD_FRAME' });
        if (msg.payload.length > MAX_SIGNAL_CHARS)
          return this.send(conn.ws, { t: 'error', code: 'TOO_LARGE' });
        const targets = this.byDevice.get(msg.to);
        if (!targets?.size) return this.send(conn.ws, { t: 'signal-failed', to: msg.to });
        for (const c of targets)
          this.send(c.ws, { t: 'signal', from: device.signPub, payload: msg.payload });
        return;
      }
      default:
        return this.send(conn.ws, { t: 'error', code: 'BAD_FRAME' });
    }
  }

  private async authenticate(conn: Conn, msg: Record<string, unknown>): Promise<void> {
    if (Date.now() - conn.nonceAt > CHALLENGE_MS) return this.reject(conn, 'NOT_AUTHENTICATED');
    const { deviceId, sig } = msg;
    if (typeof deviceId !== 'string' || typeof sig !== 'string')
      return this.reject(conn, 'INVALID_SIGNATURE');
    // The challenge is single use: whatever happens next, this nonce cannot be tried again.
    const nonce = conn.nonce;
    conn.nonce = '';
    if (!nonce || !verifyEd25519(deviceId, wsText(nonce), sig))
      return this.reject(conn, 'INVALID_SIGNATURE');
    const device = await this.chat.authDevice(deviceId);
    if (!device) return this.reject(conn, 'INVALID_SIGNATURE');

    conn.device = device;
    this.pending.delete(conn.ws);
    let set = this.byDevice.get(device.signPub);
    if (!set) this.byDevice.set(device.signPub, (set = new Set()));
    set.add(conn);
    const count = (this.perUser.get(device.userId) ?? 0) + 1;
    this.perUser.set(device.userId, count);
    if (count === 1) await this.users.setOnline(device.userId, true);

    // Register first, then read the queue, so a message arriving in between is pushed live (duplicates are filtered).
    const waiting = await this.chat.queued(device);
    this.send(conn.ws, { t: 'ready', userId: device.userId, queued: waiting.length });
    for (const m of waiting) this.deliver(conn, m);
  }

  private wire(m: QueuedMessage): Record<string, unknown> {
    return {
      t: 'message',
      eid: m.eid,
      id: m.clientId,
      from: m.from,
      createdAt: TimestampUtil.iso(m.createdAt),
      envelope: m.envelope,
      media: m.media,
    };
  }

  private deliver(conn: Conn, m: QueuedMessage): void {
    if (conn.sent.has(m.eid)) return;
    conn.sent.add(m.eid);
    this.send(conn.ws, this.wire(m));
  }

  private push(signPub: string, d: Delivery): void {
    for (const c of this.byDevice.get(signPub) ?? []) this.deliver(c, d);
  }

  private async dropped(conn: Conn): Promise<void> {
    this.pending.delete(conn.ws);
    const device = conn.device;
    if (!device) return;
    const set = this.byDevice.get(device.signPub);
    set?.delete(conn);
    if (set && set.size === 0) this.byDevice.delete(device.signPub);
    const count = (this.perUser.get(device.userId) ?? 1) - 1;
    if (count <= 0) {
      this.perUser.delete(device.userId);
      await this.users.setOnline(device.userId, false);
    } else this.perUser.set(device.userId, count);
  }
}
