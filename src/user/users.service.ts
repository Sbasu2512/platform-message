import { Injectable } from '@nestjs/common';
import { Prisma } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FunctionReturns } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';
import { UsernameUtil } from '../common/utils/username.util.js';

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  async getUserById(userId: string): Promise<FunctionReturns> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
      });

      if (!user) {
        return {
          success: false,
          error: StringUtil.get('USER_NOT_FOUND'),
        };
      }

      return {
        success: true,
        data: user,
      };
    } catch {
      return {
        success: false,
        error: StringUtil.get('INTERNAL_SERVER_ERROR'),
      };
    }
  }

  async isUsernameTaken(username: string): Promise<boolean> {
    const normalizedUsername = UsernameUtil.normalize(username);

    const user = await this.prisma.user.findUnique({
      where: { username: normalizedUsername },
      select: { id: true },
    });

    return user !== null;
  }

  async createUser(
    username: string,
    displayName: string,
  ): Promise<FunctionReturns> {
    const normalizedUsername = UsernameUtil.normalize(username);

    if (!UsernameUtil.isValid(normalizedUsername)) {
      return {
        success: false,
        error: StringUtil.get('INVALID_USERNAME'),
      };
    }

    try {
      const isTaken = await this.isUsernameTaken(normalizedUsername);

      if (isTaken) {
        const suggestions =
          UsernameUtil.generateUsernameSuggestions(normalizedUsername);

        const takenUsers = await this.prisma.user.findMany({
          where: {
            username: { in: suggestions },
          },
          select: { username: true },
        });

        const takenSet = new Set(takenUsers.map((user) => user.username));

        return {
          success: false,
          error: StringUtil.get('USERNAME_TAKEN'),
          data: suggestions.filter(
            (suggestion) => !takenSet.has(suggestion),
          ),
        };
      }

      const now = BigInt(Date.now());

      const newUser = await this.prisma.user.create({
        data: {
          username: normalizedUsername,
          displayName: displayName.trim(),
          createdAt: now,
          updatedAt: now,
          lastLogin: null,
        },
      });

      return {
        success: true,
        data: newUser,
      };
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return {
          success: false,
          error: StringUtil.get('USERNAME_TAKEN'),
          data: UsernameUtil.generateUsernameSuggestions(normalizedUsername),
        };
      }

      return {
        success: false,
        error: StringUtil.get('INTERNAL_SERVER_ERROR'),
      };
    }
  }
}