import { Controller, Get, Res, UseGuards, Req } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Response } from 'express';
import { failureOf, reply } from '../common/api-response.js';
import { StringUtil } from '../common/utils/string.util.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';
import { ChatSettings } from './chat.settings.js';
import { DeviceAuthGuard, type DeviceRequest } from './device-auth.guard.js';

/** Short-lived TURN credentials (coturn "use-auth-secret" scheme). Off until CALLS_ENABLED=true. */
@Controller('v1/calls')
@UseGuards(DeviceAuthGuard)
export class CallsController {
  constructor(private readonly settings: ChatSettings) {}

  @Get('ice')
  ice(@Req() req: DeviceRequest, @Res({ passthrough: true }) res: Response) {
    const s = this.settings;
    if (!s.callsEnabled)
      return reply(
        res,
        'platform-message-api-chat',
        failureOf('CALLS_DISABLED', StringUtil.get('CALLS_DISABLED')),
      );
    const expires = Math.floor(Date.now() / 1000) + s.turnTtlSeconds;
    const username = `${expires}:${req.device!.userId}`;
    const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
    if (s.stunUrls.length) iceServers.push({ urls: s.stunUrls });
    if (s.turnUrls.length && s.turnSecret)
      iceServers.push({
        urls: s.turnUrls,
        username,
        credential: createHmac('sha1', s.turnSecret).update(username).digest('base64'),
      });
    return reply(res, 'platform-message-api-chat', {
      success: true,
      data: { iceServers, expiresAt: TimestampUtil.iso(expires * 1000) },
    });
  }
}
