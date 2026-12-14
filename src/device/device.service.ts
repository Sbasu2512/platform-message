import { Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { failureOf } from '../common/api-response.js';
import type { ErrorCode, FunctionReturns } from '../common/types.js';
import { decodeBase64, verifyEd25519 } from '../common/utils/ed25519.util.js';
import { StringUtil } from '../common/utils/string.util.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';
import { UsernameUtil } from '../common/utils/username.util.js';
import { hashToken } from '../user/users.service.js';
import type { BundleDto, RegisterDeviceDto, SignedProofDto } from './dto/device.dto.js';
import { toDeviceResponse } from './device.serializer.js';

export const MAX_LINKED_DESKTOPS = 3;
/** A signed approval must expire soon, so an old one found later is useless. */
export const MAX_PROOF_LIFETIME_MS = 10 * 60_000;

const failure = (code: ErrorCode): FunctionReturns => failureOf(code, StringUtil.get(code));

// The texts the apps sign. They name the user, the key and the expiry, so a signature cannot be reused elsewhere.
export const bundleText = (b: BundleDto): string =>
  `pb/bundle/v1|${b.phoneId}|${b.signPub}|${b.boxPub}|${b.prekey.id}|${b.prekey.pub}`;
export const linkText = (userId: string, desktopSignPub: string, expires: string): string =>
  `pb/link/v1|${userId}|${desktopSignPub}|${expires}`;
export const revokeText = (userId: string, deviceId: string, expires: string): string =>
  `pb/revoke/v1|${userId}|${deviceId}|${expires}`;

function validBundle(b: BundleDto): boolean {
  return (
    decodeBase64(b.signPub, 32) !== null &&
    decodeBase64(b.boxPub, 32) !== null &&
    decodeBase64(b.prekey.pub, 32) !== null &&
    decodeBase64(b.phoneId, 32) !== null &&
    verifyEd25519(b.signPub, bundleText(b), b.sig) // proves the sender holds the private key
  );
}

/** `expires` arrives as an ISO UTC string; the database and the arithmetic use epoch milliseconds. */
const freshExpiry = (expires: string, now: number): boolean => {
  const epoch = TimestampUtil.parseIso(expires);
  return epoch !== null && epoch > now && epoch <= now + MAX_PROOF_LIFETIME_MS;
};

function tokenMatches(
  token: string,
  storedHash: string | null,
  expiresAt: bigint | null,
  now: number,
): boolean {
  if (!storedHash || expiresAt === null || BigInt(now) > expiresAt) return false;
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class DeviceService {
  constructor(private readonly prisma: PrismaService) {}

  private activePhone(userId: string) {
    return this.prisma.device.findFirst({ where: { userId, kind: 'PHONE', revokedAt: null } });
  }

  async registerDevice(userId: string, dto: RegisterDeviceDto): Promise<FunctionReturns> {
    const now = Date.now();
    if (!validBundle(dto.bundle)) return failure('INVALID_BUNDLE');

    try {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!user) return failure('USER_NOT_FOUND');

      const data = {
        userId,
        kind: dto.kind,
        name: dto.name.trim(),
        signPub: dto.bundle.signPub,
        boxPub: dto.bundle.boxPub,
        prekeyId: dto.bundle.prekey.id,
        prekeyPub: dto.bundle.prekey.pub,
        bundleSig: dto.bundle.sig,
        phoneId: dto.bundle.phoneId,
        createdAt: BigInt(now),
      };

      if (dto.kind === 'PHONE') {
        if (
          !dto.registrationToken ||
          !tokenMatches(
            dto.registrationToken,
            user.registrationTokenHash,
            user.registrationTokenExpiresAt,
            now,
          )
        ) {
          return failure('INVALID_REGISTRATION_TOKEN');
        }
        if (await this.activePhone(userId)) return failure('PHONE_ALREADY_REGISTERED');
        // The token is used up in the same transaction that stores the phone.
        const [device] = await this.prisma.$transaction([
          this.prisma.device.create({ data }),
          this.prisma.user.update({
            where: { id: userId },
            data: { registrationTokenHash: null, registrationTokenExpiresAt: null },
          }),
        ]);
        return { success: true, data: toDeviceResponse(device) };
      }

      // A desktop: the phone must approve it, and it must belong to the same phone number.
      const phone = await this.activePhone(userId);
      if (!phone) return failure('PHONE_REQUIRED');
      const proof = dto.linkProof;
      if (
        !proof ||
        !freshExpiry(proof.expires, now) ||
        !verifyEd25519(
          phone.signPub,
          linkText(userId, dto.bundle.signPub, proof.expires),
          proof.sig,
        )
      ) {
        return failure('INVALID_LINK_PROOF');
      }
      if (dto.bundle.phoneId !== phone.phoneId) return failure('INVALID_BUNDLE');
      const desktops = await this.prisma.device.count({
        where: { userId, kind: 'DESKTOP', revokedAt: null },
      });
      if (desktops >= MAX_LINKED_DESKTOPS) return failure('DEVICE_LIMIT_REACHED');
      const device = await this.prisma.device.create({
        data: { ...data, linkedPhoneId: phone.id },
      });
      return { success: true, data: toDeviceResponse(device) };
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Either this key is already registered, or the one-active-phone index stopped a second phone.
        const same = await this.prisma.device
          .findUnique({ where: { signPub: dto.bundle.signPub } })
          .catch(() => null);
        return failure(same ? 'DEVICE_ALREADY_REGISTERED' : 'PHONE_ALREADY_REGISTERED');
      }
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  /** The public key bundles other people need to message this user (active devices only). */
  async listDevices(userId: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true },
      });
      if (!user) return failure('USER_NOT_FOUND');
      const devices = await this.prisma.device.findMany({
        where: { userId, revokedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      return { success: true, data: devices.map(toDeviceResponse) };
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  async listDevicesByUsername(username: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { username: UsernameUtil.normalize(username) },
        select: { id: true },
      });
      return user ? this.listDevices(user.id) : failure('USER_NOT_FOUND');
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  /** Revokes a device. Signed by the user's phone, or by the device itself. Revoking a phone also revokes its desktops. */
  async revokeDevice(
    userId: string,
    deviceId: string,
    proof: SignedProofDto,
  ): Promise<FunctionReturns> {
    const now = Date.now();
    try {
      const device = await this.prisma.device.findFirst({
        where: { id: deviceId, userId, revokedAt: null },
      });
      if (!device) return failure('DEVICE_NOT_FOUND');
      if (!freshExpiry(proof.expires, now)) return failure('INVALID_SIGNATURE');

      const text = revokeText(userId, deviceId, proof.expires);
      const phone = await this.activePhone(userId);
      const allowed =
        verifyEd25519(device.signPub, text, proof.sig) ||
        (phone !== null && verifyEd25519(phone.signPub, text, proof.sig));
      if (!allowed) return failure('INVALID_SIGNATURE');

      const where =
        device.kind === 'PHONE'
          ? { OR: [{ id: device.id }, { linkedPhoneId: device.id }], revokedAt: null }
          : { id: device.id, revokedAt: null };
      const { count } = await this.prisma.device.updateMany({
        where,
        data: { revokedAt: BigInt(now) },
      });
      return { success: true, data: { revoked: count } };
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }
}
