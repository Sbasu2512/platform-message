import { Controller, Get, Headers, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { failureOf, reply } from '../common/api-response.js';
import type { ErrorCode, FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';
import { ChatService } from './chat.service.js';
import { ChatSettings } from './chat.settings.js';
import { DeviceAuthGuard, type DeviceRequest } from './device-auth.guard.js';
import { MediaStorage, TooLargeError } from './media.storage.js';

const SERVICE = 'platform-message-api-chat';
const fail = (code: ErrorCode): FunctionReturns => failureOf(code, StringUtil.get(code));

/** Encrypted pictures and videos. The server only holds ciphertext, and deletes it once delivered. */
@Controller('v1/media')
@UseGuards(DeviceAuthGuard)
export class MediaController {
  constructor(
    private readonly chat: ChatService,
    private readonly settings: ChatSettings,
    private readonly storage: MediaStorage,
  ) {}

  @Post()
  async upload(
    @Req() req: DeviceRequest,
    @Res({ passthrough: true }) res: Response,
    @Headers('content-type') contentType?: string,
    @Headers('x-pb-content-sha256') claimedHash?: string,
  ) {
    const device = req.device!;
    if (!contentType?.toLowerCase().startsWith('application/octet-stream'))
      return reply(res, SERVICE, fail('UNSUPPORTED_CONTENT_TYPE'));
    if (!claimedHash || !/^[0-9a-f]{64}$/i.test(claimedHash))
      return reply(res, SERVICE, fail('MEDIA_HASH_MISMATCH'));
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > this.settings.mediaMaxBytes)
      return reply(res, SERVICE, fail('TOO_LARGE'));
    if ((await this.chat.pendingMediaCount(device)) >= this.settings.maxPendingMedia)
      return reply(res, SERVICE, fail('QUEUE_FULL'));

    const id = randomUUID();
    try {
      const { size, sha256 } = await this.storage.write(id, req, this.settings.mediaMaxBytes);
      if (sha256 !== claimedHash.toLowerCase()) {
        await this.storage.remove(id);
        return reply(res, SERVICE, fail('MEDIA_HASH_MISMATCH'));
      }
      const result = await this.chat.addMedia(device, id, size, sha256);
      const data = result.data as { mediaId: string; size: number; expiresAt: bigint };
      return reply(
        res,
        SERVICE,
        {
          success: true,
          data: {
            mediaId: data.mediaId,
            size: data.size,
            expiresAt: TimestampUtil.iso(data.expiresAt),
          },
        },
        201,
      );
    } catch (error) {
      await this.storage.remove(id).catch(() => undefined);
      return reply(
        res,
        SERVICE,
        fail(error instanceof TooLargeError ? 'TOO_LARGE' : 'INTERNAL_SERVER_ERROR'),
      );
    }
  }

  @Get(':id')
  async download(@Req() req: DeviceRequest, @Param('id') id: string, @Res() res: Response) {
    const device = req.device!;
    if (!(await this.chat.canReadMedia(device, id)))
      return res.json(reply(res, SERVICE, fail('MEDIA_NOT_FOUND')));
    const file = await this.storage.open(id);
    if (!file) return res.json(reply(res, SERVICE, fail('MEDIA_NOT_FOUND')));
    res
      .status(200)
      .set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.size) });
    file.stream.pipe(res);
  }
}
