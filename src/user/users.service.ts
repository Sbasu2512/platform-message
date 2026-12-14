import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { UsernameUtil } from '../common/utils/username.util.js';
import { toUserResponse } from './user.serializer.js';

/** How long a new user has to register their first phone with the token they were given. */
export const REGISTRATION_TOKEN_TTL_MS = 15 * 60_000;
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const failure = (code: NonNullable<FunctionReturns['code']>, data?: unknown): FunctionReturns => ({
  success: false,
  code,
  error: StringUtil.get(code),
  ...(data === undefined ? {} : { data }),
});

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  async getUserById(userId: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      return user ? { success: true, data: toUserResponse(user) } : failure('USER_NOT_FOUND');
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  async getUserByUsername(username: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { username: UsernameUtil.normalize(username) },
      });
      return user ? { success: true, data: toUserResponse(user) } : failure('USER_NOT_FOUND');
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  async isUsernameTaken(username: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { username: UsernameUtil.normalize(username) },
      select: { id: true },
    });
    return user !== null;
  }

  /** Up to 8 free alternatives to a username (the ones already taken are filtered out). */
  private async freeSuggestions(username: string): Promise<string[]> {
    const suggestions = UsernameUtil.generateUsernameSuggestions(username);
    const taken = await this.prisma.user.findMany({
      where: { username: { in: suggestions } },
      select: { username: true },
    });
    const takenSet = new Set(taken.map((u: { username: string }) => u.username));
    return suggestions.filter((s) => !takenSet.has(s));
  }

  /** Lets a sign-up form check a name while the person types. Suggestions only when it is taken. */
  async checkUsername(username: string): Promise<FunctionReturns> {
    const normalized = UsernameUtil.normalize(username);
    if (!UsernameUtil.isValid(normalized)) return failure('INVALID_USERNAME');
    try {
      if (!(await this.isUsernameTaken(normalized))) {
        return { success: true, data: { username: normalized, available: true, suggestions: [] } };
      }
      return {
        success: true,
        data: {
          username: normalized,
          available: false,
          suggestions: await this.freeSuggestions(normalized),
        },
      };
    } catch {
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  async createUser(username: string, displayName: string): Promise<FunctionReturns> {
    const normalized = UsernameUtil.normalize(username);
    if (!UsernameUtil.isValid(normalized)) return failure('INVALID_USERNAME');

    try {
      if (await this.isUsernameTaken(normalized)) {
        return failure('USERNAME_TAKEN', await this.freeSuggestions(normalized));
      }

      const now = BigInt(Date.now());
      // Whoever creates the account gets one secret, once, to register the first phone's keys.
      // Without it, anybody who learned the user id could register their own key first.
      const registrationToken = randomBytes(32).toString('base64url');
      const user = await this.prisma.user.create({
        data: {
          registrationTokenHash: hashToken(registrationToken),
          registrationTokenExpiresAt: now + BigInt(REGISTRATION_TOKEN_TTL_MS),
          username: normalized,
          displayName: displayName.trim(),
          createdAt: now,
          updatedAt: now,
          lastLogin: null,
        },
      });
      return { success: true, data: { ...toUserResponse(user), registrationToken } };
    } catch (error: unknown) {
      // Two sign-ups for the same name at the same moment: the database's unique index decides.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return failure('USERNAME_TAKEN', await this.freeSuggestions(normalized).catch(() => []));
      }
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  async updateDisplayName(userId: string, displayName: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: { displayName: displayName.trim(), updatedAt: BigInt(Date.now()) },
      });
      return { success: true, data: toUserResponse(user) };
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return failure('USER_NOT_FOUND');
      }
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  /**
   * Marks the user as verified. Called only by the reverse-OTP flow, after the user's own SMS reached us
   * from their number. There is deliberately no public endpoint for this.
   */
  async markVerified(userId: string): Promise<FunctionReturns> {
    try {
      const now = BigInt(Date.now());
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: { isVerified: true, verifiedAt: now, updatedAt: now },
      });
      return { success: true, data: toUserResponse(user) };
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return failure('USER_NOT_FOUND');
      }
      return failure('INTERNAL_SERVER_ERROR');
    }
  }

  /** Online / offline. Going online also records the login time. Used by the realtime connection. */
  async setOnline(userId: string, online: boolean): Promise<FunctionReturns> {
    try {
      const now = BigInt(Date.now());
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: online
          ? { isActive: true, lastLogin: now, updatedAt: now }
          : { isActive: false, updatedAt: now },
      });
      return { success: true, data: toUserResponse(user) };
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return failure('USER_NOT_FOUND');
      }
      return failure('INTERNAL_SERVER_ERROR');
    }
  }
}
