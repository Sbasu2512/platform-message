import { TimestampUtil } from './timestamp.util.js';

describe('TimestampUtil (epoch in the database, ISO UTC in the API)', () => {
  it('round-trips epoch milliseconds through the ISO UTC string', () => {
    const epoch = 1_765_700_000_123;
    const iso = TimestampUtil.iso(epoch);
    expect(iso).toBe('2025-12-14T08:13:20.123Z');
    expect(TimestampUtil.parseIso(iso)).toBe(epoch);
    expect(TimestampUtil.iso(BigInt(epoch))).toBe(iso);
    expect(TimestampUtil.isoOrNull(null)).toBeNull();
  });

  it('accepts only the exact form it sends', () => {
    for (const bad of [
      '2025-12-14',
      '2025-12-14T08:13:20Z',
      '2025-12-14T13:43:20.123+05:30',
      '2025-02-30T00:00:00.000Z',
      'tomorrow',
      1765700000123,
      null,
    ]) {
      expect(TimestampUtil.parseIso(bad)).toBeNull();
    }
  });
});
