import { Prisma } from '../generated/prisma/client.js';
import { REGISTRATION_TOKEN_TTL_MS, UserService, hashToken } from './users.service.js';
import { toUserResponse } from './user.serializer.js';

const row = (over = {}) => ({
  id: '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11',
  username: 'anna',
  displayName: 'Anna',
  createdAt: 1_700_000_000_000n,
  updatedAt: 1_700_000_000_000n,
  lastLogin: null,
  isActive: false,
  isVerified: false,
  verifiedAt: null,
  registrationTokenHash: null,
  registrationTokenExpiresAt: null,
  ...over,
});
const knownError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: '7' });

function setup() {
  const user = {
    findUnique: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
  };
  return { user, service: new UserService({ user } as never) };
}

describe('toUserResponse', () => {
  it('turns BigInt times into ISO strings so the user can be sent as JSON', () => {
    const out = toUserResponse(row({ lastLogin: 1_700_000_100_000n }));
    expect(out.createdAt).toBe('2023-11-14T22:13:20.000Z');
    expect(out.lastLogin).toBe('2023-11-14T22:15:00.000Z');
    expect(() => JSON.stringify(out)).not.toThrow();
    expect(toUserResponse(row()).lastLogin).toBeNull();
  });
});

describe('UserService', () => {
  it('finds a user by id and reports a missing one', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(row());
    expect((await service.getUserById('x')).data.username).toBe('anna');
    user.findUnique.mockResolvedValueOnce(null);
    expect(await service.getUserById('x')).toMatchObject({
      success: false,
      code: 'USER_NOT_FOUND',
    });
    user.findUnique.mockRejectedValueOnce(new Error('db down'));
    expect(await service.getUserById('x')).toMatchObject({
      success: false,
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  it('looks usernames up case-insensitively', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(row());
    await service.getUserByUsername('  ANNA ');
    expect(user.findUnique).toHaveBeenCalledWith({ where: { username: 'anna' } });
  });

  it('creates a user with a normalised username and trimmed name', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(null);
    user.create.mockImplementationOnce(async ({ data }) => row(data));
    const result = await service.createUser('  Anna.K ', '  Anna K  ');
    expect(result.success).toBe(true);
    const data = user.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ username: 'anna.k', displayName: 'Anna K', lastLogin: null });
    expect(typeof data.createdAt).toBe('bigint');
    expect(result.data.username).toBe('anna.k');
    // a one-time registration token is returned once; only its hash is stored, with an expiry
    expect(result.data.registrationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(data.registrationTokenHash).toBe(hashToken(result.data.registrationToken));
    expect(data.registrationTokenHash).not.toContain(result.data.registrationToken);
    expect(data.registrationTokenExpiresAt - data.createdAt).toBe(
      BigInt(REGISTRATION_TOKEN_TTL_MS),
    );
    expect(result.data).not.toHaveProperty('registrationTokenHash');
  });

  it('rejects invalid usernames without touching the database', async () => {
    const { user, service } = setup();
    expect(await service.createUser('a!', 'A')).toMatchObject({
      success: false,
      code: 'INVALID_USERNAME',
    });
    expect(user.findUnique).not.toHaveBeenCalled();
  });

  it('answers a taken username with free alternatives only', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(row());
    user.findMany.mockImplementationOnce(async ({ where }) => [{ username: where.username.in[0] }]);
    const result = await service.createUser('anna', 'Anna');
    expect(result).toMatchObject({ success: false, code: 'USERNAME_TAKEN' });
    expect(result.data.length).toBeGreaterThan(0);
    expect(result.data).not.toContain('anna');
    expect(user.create).not.toHaveBeenCalled();
  });

  it('handles a race on the unique index (P2002) as "taken"', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(null);
    user.create.mockRejectedValueOnce(knownError('P2002'));
    expect(await service.createUser('anna', 'Anna')).toMatchObject({
      success: false,
      code: 'USERNAME_TAKEN',
    });
    user.findUnique.mockResolvedValueOnce(null);
    user.create.mockRejectedValueOnce(new Error('boom'));
    expect(await service.createUser('anna', 'Anna')).toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  it('checks availability', async () => {
    const { user, service } = setup();
    user.findUnique.mockResolvedValueOnce(null);
    expect((await service.checkUsername('Anna')).data).toEqual({
      username: 'anna',
      available: true,
      suggestions: [],
    });
    user.findUnique.mockResolvedValueOnce(row());
    const taken = await service.checkUsername('anna');
    expect(taken.success).toBe(true);
    expect(taken.data.available).toBe(false);
    expect(taken.data.suggestions.length).toBeGreaterThan(0);
    expect(await service.checkUsername('x')).toMatchObject({
      success: false,
      code: 'INVALID_USERNAME',
    });
  });

  it('changes the display name and reports a missing user (P2025)', async () => {
    const { user, service } = setup();
    user.update.mockImplementationOnce(async ({ data }) => row(data));
    const ok = await service.updateDisplayName('id', '  New Name ');
    expect(ok.data.displayName).toBe('New Name');
    expect(typeof user.update.mock.calls[0][0].data.updatedAt).toBe('bigint');
    user.update.mockRejectedValueOnce(knownError('P2025'));
    expect(await service.updateDisplayName('id', 'x')).toMatchObject({ code: 'USER_NOT_FOUND' });
  });

  it('marks a user verified, and online / offline', async () => {
    const { user, service } = setup();
    user.update.mockImplementationOnce(async ({ data }) => row(data));
    const verified = await service.markVerified('id');
    expect(verified.data).toMatchObject({ isVerified: true });
    expect(verified.data.verifiedAt).not.toBeNull();

    user.update.mockImplementationOnce(async ({ data }) => row(data));
    const online = await service.setOnline('id', true);
    expect(online.data.isActive).toBe(true);
    expect(user.update.mock.calls[1][0].data.lastLogin).toEqual(expect.any(BigInt));
    user.update.mockImplementationOnce(async ({ data }) => row(data));
    await service.setOnline('id', false);
    expect(user.update.mock.calls[2][0].data).not.toHaveProperty('lastLogin');
    user.update.mockRejectedValueOnce(knownError('P2025'));
    expect(await service.setOnline('id', true)).toMatchObject({ code: 'USER_NOT_FOUND' });
  });
});
