import type { User } from '../generated/prisma/client.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';

export interface UserResponse {
  id: string;
  username: string;
  displayName: string;
  /** Online right now. */
  isActive: boolean;
  /** Has proved ownership of a phone number. */
  isVerified: boolean;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastLogin: string | null;
}

const iso = TimestampUtil.iso;
const isoOrNull = TimestampUtil.isoOrNull;

/**
 * The database stores times as BigInt epoch milliseconds, which JSON cannot carry
 * (JSON.stringify throws on BigInt), so every user leaves the API through here.
 * Secrets (the registration token hash) are deliberately not copied.
 */
export function toUserResponse(user: User): UserResponse {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isActive: user.isActive,
    isVerified: user.isVerified,
    verifiedAt: isoOrNull(user.verifiedAt),
    createdAt: iso(user.createdAt),
    updatedAt: iso(user.updatedAt),
    lastLogin: isoOrNull(user.lastLogin),
  };
}
