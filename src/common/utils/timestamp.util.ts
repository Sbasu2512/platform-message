import { FunctionReturns } from '../types.js';

export class TimestampUtil {
  /**
   * Current Unix timestamp in milliseconds.
   */
  static now(): bigint {
    return BigInt(Date.now());
  }

  /**
   * Convert epoch milliseconds to ISO 8601 UTC.
   */
  static toISOString(epochMs: bigint | number): FunctionReturns {
    return {
      success: true,
      data: new Date(Number(epochMs)).toISOString(),
    };
  }

  /**
   * Convert ISO 8601 timestamp to epoch milliseconds.
   */
  static fromISOString(isoString: string): FunctionReturns {
    const timestamp = Date.parse(isoString);

    if (Number.isNaN(timestamp)) {
      return {
        success: false,
        error: 'INVALID_TIMESTAMP',
      };
    }

    return {
      success: true,
      data: BigInt(timestamp),
    };
  }

  /** Epoch milliseconds (as stored in the database) to the ISO 8601 UTC string the API sends. */
  static iso(epochMs: bigint | number): string {
    return new Date(Number(epochMs)).toISOString();
  }

  static isoOrNull(epochMs: bigint | number | null): string | null {
    return epochMs === null ? null : TimestampUtil.iso(epochMs);
  }

  /**
   * The ISO 8601 UTC string the API accepts, back to epoch milliseconds, or null when it is not exactly
   * the form we send (`2026-12-14T08:12:00.000Z`). One accepted spelling per instant keeps signed texts unambiguous.
   */
  static parseIso(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const epoch = Date.parse(value);
    return Number.isNaN(epoch) || new Date(epoch).toISOString() !== value ? null : epoch;
  }
}
