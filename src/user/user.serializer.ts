import type { User } from '../generated/prisma/client.js';

export interface UserResponse {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastLogin: string | null;
}

const iso = (epochMs: bigint): string => new Date(Number(epochMs)).toISOString();

/**
 * The database stores times as BigInt epoch milliseconds, which JSON cannot carry
 * (JSON.stringify throws on BigInt), so every user leaves the API through here.
 */
export function toUserResponse(user: User): UserResponse {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isActive: user.isActive,
    createdAt: iso(user.createdAt),
    updatedAt: iso(user.updatedAt),
    lastLogin: user.lastLogin === null ? null : iso(user.lastLogin),
  };
}
