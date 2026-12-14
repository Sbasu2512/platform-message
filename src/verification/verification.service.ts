import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { failureOf } from '../common/api-response.js';
import type { ErrorCode, FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hashToken, UserService } from '../user/users.service.js';

export const CHALLENGE_TTL_MS = 10 * 60_000;
// No 0/O/1/I, so a code read off a screen is hard to mistype.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_IN_TEXT = /PB-([A-HJ-NP-Z2-9]{8})/i;

const failure = (code: ErrorCode): FunctionReturns => failureOf(code, StringUtil.get(code));

/** The same hash the apps put in their key bundle: sha256("pb/phone/v1:" + last 10 digits), base64. */
export const phoneIdOf = (number: string): string =>
  createHash('sha256')
    .update(`pb/phone/v1:${number.replace(/\D/g, '').slice(-10)}`)
    .digest('base64');

const newCode = (): string =>
  Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly users: UserService,
  ) {}

  private get verificationNumber(): string | undefined {
    return this.config.get<string>('VERIFICATION_PHONE_NUMBER')?.trim() || undefined;
  }

  /**
   * Starts a reverse-OTP check. The user must already have registered a phone (its key bundle names their number).
   * Returns what to send and where. Asking again while a challenge is still valid returns the same one.
   */
  async startChallenge(userId: string): Promise<FunctionReturns> {
    const sendTo = this.verificationNumber;
    if (!sendTo || !this.config.get<string>('VERIFICATION_WEBHOOK_SECRET'))
      return failure('VERIFICATION_NOT_CONFIGURED');
    try {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!user) return failure('USER_NOT_FOUND');
      if (user.isVerified) return failure('ALREADY_VERIFIED');
      const phone = await this.prisma.device.findFirst({
        where: { userId, kind: 'PHONE', revokedAt: null },
      });
      if (!phone) return failure('PHONE_REQUIRED');

      const now = Date.now();
      const code = newCode();
      // Only the hash is stored, so an unexpired code is not recoverable; a new request replaces it.
      const data = {
        codeHash: hashToken(code),
        createdAt: BigInt(now),
        expiresAt: BigInt(now + CHALLENGE_TTL_MS),
      };
      await this.prisma.verificationChallenge.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
      return {
        success: true,
        data: {
          sendTo,
          message: `PB-${code}`,
          expiresAt: new Date(now + CHALLENGE_TTL_MS).toISOString(),
        },
      };
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  /**
   * Called by the SMS forwarder for every SMS the verification phone receives. The user is verified only when
   * the text holds a live code AND it came from the number their registered phone key bundle is bound to.
   */
  async handleInboundSms(
    secret: string | undefined,
    from: string,
    body: string,
  ): Promise<FunctionReturns> {
    const expected = this.config.get<string>('VERIFICATION_WEBHOOK_SECRET');
    if (!expected) return failure('VERIFICATION_NOT_CONFIGURED');
    if (!sameSecret(secret, expected)) return failure('UNAUTHORIZED_WEBHOOK');

    const match = CODE_IN_TEXT.exec(body);
    if (!match) return failure('VERIFICATION_FAILED');
    try {
      const challenge = await this.prisma.verificationChallenge.findUnique({
        where: { codeHash: hashToken(match[1].toUpperCase()) },
      });
      if (!challenge || BigInt(Date.now()) > challenge.expiresAt)
        return failure('VERIFICATION_FAILED');

      const phone = await this.prisma.device.findFirst({
        where: { userId: challenge.userId, kind: 'PHONE', revokedAt: null },
      });
      if (!phone || phone.phoneId !== phoneIdOf(from)) return failure('VERIFICATION_FAILED');

      const verified = await this.users.markVerified(challenge.userId);
      if (!verified.success) return verified;
      await this.prisma.verificationChallenge
        .delete({ where: { userId: challenge.userId } })
        .catch(() => undefined);
      return { success: true, data: { userId: challenge.userId, isVerified: true } };
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }
}
