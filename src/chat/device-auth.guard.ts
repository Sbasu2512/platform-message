import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { failureOf, reply } from '../common/api-response.js';
import type { ErrorCode } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';
import { verifyEd25519 } from '../common/utils/ed25519.util.js';
import { ChatService } from './chat.service.js';

export const REQUEST_WINDOW_MS = 5 * 60_000;
export const NONCE_MEMORY_MS = 10 * 60_000;
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

/** The text a device signs for an HTTP request. */
export const requestText = (
  method: string,
  path: string,
  time: string,
  nonce: string,
  bodySha256: string,
): string => `pb/http/v1|${method.toUpperCase()}|${path}|${time}|${nonce}|${bodySha256}`;

export type DeviceRequest = Request & { device?: import('../generated/prisma/client.js').Device };

/**
 * Signed requests: X-PB-Device, X-PB-Time (ISO UTC, within 5 minutes), X-PB-Nonce (used once), X-PB-Signature.
 * The 5-minute window applies only here; queued chat messages are not affected by clock differences.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  private readonly nonces = new Map<string, number>();

  constructor(private readonly chat: ChatService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<DeviceRequest>();
    const res = http.getResponse<Response>();
    const deny = (code: ErrorCode): false => {
      res.json(reply(res, 'platform-message-api-chat', failureOf(code, StringUtil.get(code))));
      return false;
    };

    const header = (name: string): string | undefined => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : undefined;
    };
    const deviceId = header('x-pb-device');
    const time = header('x-pb-time');
    const nonce = header('x-pb-nonce');
    const signature = header('x-pb-signature');
    if (!deviceId || !time || !nonce || !signature || nonce.length > 128)
      return deny('NOT_AUTHENTICATED');

    const epoch = TimestampUtil.parseIso(time);
    if (epoch === null || Math.abs(Date.now() - epoch) > REQUEST_WINDOW_MS)
      return deny('STALE_REQUEST');

    const bodyHash = (header('x-pb-content-sha256') ?? EMPTY_SHA256).toLowerCase();
    const path = req.originalUrl.split('?')[0];
    if (!verifyEd25519(deviceId, requestText(req.method, path, time, nonce, bodyHash), signature))
      return deny('INVALID_SIGNATURE');

    const device = await this.chat.authDevice(deviceId);
    if (!device) return deny('INVALID_SIGNATURE');

    // Nonces are remembered only after the signature checks out, so strangers cannot fill the memory.
    const now = Date.now();
    for (const [key, seen] of this.nonces) {
      if (now - seen <= NONCE_MEMORY_MS) break;
      this.nonces.delete(key);
    }
    const key = `${deviceId}|${nonce}`;
    if (this.nonces.has(key)) return deny('REPLAYED_REQUEST');
    this.nonces.set(key, now);

    req.device = device;
    return true;
  }
}
