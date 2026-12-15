import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { Device } from '../generated/prisma/client.js';
import { failureOf } from '../common/api-response.js';
import type { ErrorCode, FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MAX_ENVELOPE_CHARS,
  MAX_MEDIA_PER_MESSAGE,
  MAX_TARGETS,
  ORPHAN_MEDIA_MS,
  ChatSettings,
} from './chat.settings.js';
import { MediaStorage } from './media.storage.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SWEEP_MS = 10 * 60_000;

const fail = (code: ErrorCode, data?: unknown): FunctionReturns =>
  failureOf(code, StringUtil.get(code), data);

export type SendInput = { id: unknown; to: unknown; media?: unknown };

/** One envelope created by a send, ready to push to the recipient if they are connected. */
export type Delivery = {
  eid: string;
  clientId: string;
  recipientSignPub: string;
  from: string;
  createdAt: bigint;
  envelope: string;
  media: string[];
};

export type QueuedMessage = Omit<Delivery, 'recipientSignPub'>;

/** Store-and-forward: opaque envelopes wait here until the recipient device acknowledges them. */
@Injectable()
export class ChatService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ChatService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: ChatSettings,
    private readonly storage: MediaStorage,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The active (not removed) device with this signing key, or null. */
  async authDevice(signPub: string): Promise<Device | null> {
    try {
      const device = await this.prisma.device.findUnique({ where: { signPub } });
      return device && device.revokedAt === null ? device : null;
    } catch {
      return null;
    }
  }

  /** Validates and stores one message for several recipient devices, all or nothing. Safe to repeat with the same id. */
  async send(sender: Device, input: SendInput): Promise<FunctionReturns> {
    const { id, to } = input;
    const media = input.media ?? [];
    if (
      typeof id !== 'string' ||
      id.length < 1 ||
      id.length > 64 ||
      !Array.isArray(to) ||
      to.length === 0
    )
      return fail('BAD_FRAME');
    if (!Array.isArray(media) || media.some((m) => typeof m !== 'string' || !UUID.test(m)))
      return fail('BAD_FRAME');
    if (to.length > MAX_TARGETS) return fail('TOO_MANY_TARGETS');
    if (media.length > MAX_MEDIA_PER_MESSAGE) return fail('TOO_MANY_TARGETS');

    const targets = new Map<string, string>();
    for (const t of to as Array<{ deviceId?: unknown; envelope?: unknown }>) {
      if (!t || typeof t.deviceId !== 'string' || typeof t.envelope !== 'string' || !t.envelope)
        return fail('BAD_FRAME');
      if (t.envelope.length > MAX_ENVELOPE_CHARS) return fail('TOO_LARGE');
      targets.set(t.deviceId, t.envelope);
    }
    const mediaIds = [...new Set(media as string[])].map((m) => m.toLowerCase());

    try {
      const devices: Device[] = await this.prisma.device.findMany({
        where: { signPub: { in: [...targets.keys()] }, revokedAt: null },
      });
      const known = new Set(devices.map((d) => d.signPub));
      const missing = [...targets.keys()].filter((k) => !known.has(k));
      if (missing.length) return fail('UNKNOWN_DEVICE', { deviceIds: missing });

      if (mediaIds.length) {
        const owned = await this.prisma.media.findMany({
          where: { id: { in: mediaIds }, ownerDeviceId: sender.id },
        });
        if (owned.length !== mediaIds.length) return fail('MEDIA_NOT_FOUND');
      }

      const already = await this.prisma.envelope.findMany({
        where: { senderDeviceId: sender.id, clientId: id },
      });
      const done = new Set(already.map((e: { recipientDeviceId: string }) => e.recipientDeviceId));
      const fresh = devices.filter((d) => !done.has(d.id));

      const full: string[] = [];
      for (const d of fresh) {
        const waiting = await this.prisma.envelope.count({ where: { recipientDeviceId: d.id } });
        if (waiting >= this.settings.maxQueuedPerDevice) full.push(d.signPub);
      }
      if (full.length) return fail('QUEUE_FULL', { deviceIds: full });

      const now = Date.now();
      const expiresAt = BigInt(now + this.settings.messageTtlMs);
      const created: Array<{ id: string; recipientDeviceId: string; createdAt: bigint }> = [];
      try {
        await this.prisma.$transaction(async (tx: PrismaService) => {
          for (const d of fresh) {
            created.push(
              await tx.envelope.create({
                data: {
                  clientId: id,
                  senderDeviceId: sender.id,
                  recipientDeviceId: d.id,
                  envelope: targets.get(d.signPub)!,
                  mediaIds,
                  createdAt: BigInt(now),
                  expiresAt,
                },
              }),
            );
          }
          if (mediaIds.length)
            await tx.media.updateMany({
              where: { id: { in: mediaIds } },
              data: { referenced: true, expiresAt },
            });
        });
      } catch (error: unknown) {
        // A concurrent repeat of the same message already stored it.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          return { success: true, data: { deliveries: [] } };
        throw error;
      }

      const byRow = new Map(devices.map((d) => [d.id, d]));
      const deliveries: Delivery[] = created.map((e) => ({
        eid: e.id,
        clientId: id,
        recipientSignPub: byRow.get(e.recipientDeviceId)!.signPub,
        from: sender.signPub,
        createdAt: e.createdAt,
        envelope: targets.get(byRow.get(e.recipientDeviceId)!.signPub)!,
        media: mediaIds,
      }));
      return { success: true, data: { deliveries } };
    } catch (error) {
      this.log.error(error);
      return fail('INTERNAL_SERVER_ERROR');
    }
  }

  /** Everything waiting for this device, oldest first. */
  async queued(device: Device): Promise<QueuedMessage[]> {
    const rows = await this.prisma.envelope.findMany({
      where: { recipientDeviceId: device.id },
      orderBy: { createdAt: 'asc' },
      take: this.settings.maxQueuedPerDevice,
      include: { sender: true },
    });
    return rows.map(
      (e: {
        id: string;
        clientId: string;
        sender: Device;
        createdAt: bigint;
        envelope: string;
        mediaIds: string[];
      }) => ({
        eid: e.id,
        clientId: e.clientId,
        from: e.sender.signPub,
        createdAt: e.createdAt,
        envelope: e.envelope,
        media: e.mediaIds,
      }),
    );
  }

  /** The device has the message: delete it, and any file nobody else is waiting for. Returns what the sender needs to hear. */
  async ack(
    device: Device,
    eid: unknown,
  ): Promise<{ clientId: string; senderSignPub: string } | null> {
    if (typeof eid !== 'string' || !UUID.test(eid)) return null;
    try {
      const row = await this.prisma.envelope.findFirst({
        where: { id: eid, recipientDeviceId: device.id },
        include: { sender: true },
      });
      if (!row) return null;
      await this.prisma.envelope.delete({ where: { id: row.id } });
      await this.dropUnusedMedia(row.mediaIds);
      return { clientId: row.clientId, senderSignPub: row.sender.signPub };
    } catch (error) {
      this.log.error(error);
      return null;
    }
  }

  private async dropUnusedMedia(ids: string[]): Promise<void> {
    for (const id of ids) {
      const waiting = await this.prisma.envelope.count({ where: { mediaIds: { has: id } } });
      if (waiting === 0) {
        await this.prisma.media.deleteMany({ where: { id } });
        await this.storage.remove(id);
      }
    }
  }

  /** Records an upload that has been written to storage. */
  async addMedia(
    device: Device,
    id: string,
    size: number,
    sha256: string,
  ): Promise<FunctionReturns> {
    const now = Date.now();
    const expiresAt = BigInt(now + ORPHAN_MEDIA_MS);
    await this.prisma.media.create({
      data: {
        id,
        ownerDeviceId: device.id,
        size,
        sha256,
        createdAt: BigInt(now),
        expiresAt,
        referenced: false,
      },
    });
    return { success: true, data: { mediaId: id, size, expiresAt } };
  }

  async pendingMediaCount(device: Device): Promise<number> {
    return this.prisma.media.count({ where: { ownerDeviceId: device.id, referenced: false } });
  }

  /** The uploader, or a device with an envelope waiting that points at the file, may download it. */
  async canReadMedia(device: Device, mediaId: string): Promise<boolean> {
    if (!UUID.test(mediaId)) return false;
    const id = mediaId.toLowerCase();
    const media = await this.prisma.media.findUnique({ where: { id } });
    if (!media) return false;
    if (media.ownerDeviceId === device.id) return true;
    const waiting = await this.prisma.envelope.count({
      where: { recipientDeviceId: device.id, mediaIds: { has: id } },
    });
    return waiting > 0;
  }

  /** Deletes expired envelopes and uploads, in the database and on disk. */
  async sweep(): Promise<void> {
    try {
      const now = BigInt(Date.now());
      const expired = await this.prisma.envelope.findMany({ where: { expiresAt: { lt: now } } });
      if (expired.length) {
        await this.prisma.envelope.deleteMany({
          where: { id: { in: expired.map((e: { id: string }) => e.id) } },
        });
        await this.dropUnusedMedia([
          ...new Set(expired.flatMap((e: { mediaIds: string[] }) => e.mediaIds)),
        ] as string[]);
      }
      const old = await this.prisma.media.findMany({ where: { expiresAt: { lt: now } } });
      await this.dropUnusedMedia(old.map((m: { id: string }) => m.id));
    } catch (error) {
      this.log.error(error);
    }
  }
}
