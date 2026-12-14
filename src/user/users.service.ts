import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { UsernameUtil } from '../common/utils/username.util.js';
import { toUserResponse } from './user.serializer.js';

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
      const user = await this.prisma.user.create({
        data: {
          username: normalized,
          displayName: displayName.trim(),
          createdAt: now,
          updatedAt: now,
          lastLogin: null,
        },
      });
      return { success: true, data: toUserResponse(user) };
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
}
