import { FunctionReturns } from "../types.js";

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
    }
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
      }
    }

    return {
      success: true,
      data: BigInt(timestamp),
    };
  }
}