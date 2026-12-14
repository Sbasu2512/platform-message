import { createHash } from 'node:crypto';
import { hashToken } from '../user/users.service.js';
import { CHALLENGE_TTL_MS, VerificationService, phoneIdOf } from './verification.service.js';

const USER = '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11';
const SECRET = 'webhook-secret';
const NUMBER = '+91 98765 43210';

function setup(
  env: Record<string, string> = {
    VERIFICATION_PHONE_NUMBER: '+911111111111',
    VERIFICATION_WEBHOOK_SECRET: SECRET,
  },
) {
  const state = {
    user: { id: USER, isVerified: false },
    phone: { userId: USER, kind: 'PHONE', phoneId: phoneIdOf(NUMBER), revokedAt: null } as any,
    challenge: null as any,
  };
  const prisma = {
    user: { findUnique: vi.fn(async () => state.user) },
    device: { findFirst: vi.fn(async () => state.phone) },
    verificationChallenge: {
      upsert: vi.fn(async ({ create }: any) => (state.challenge = create)),
      findUnique: vi.fn(async ({ where }: any) =>
        state.challenge?.codeHash === where.codeHash ? state.challenge : null,
      ),
      delete: vi.fn(async () => (state.challenge = null)),
    },
  };
  const users = { markVerified: vi.fn(async () => ({ success: true, data: {} })) };
  const config = { get: (k: string) => env[k] };
  return {
    state,
    prisma,
    users,
    service: new VerificationService(prisma as never, config as never, users as never),
  };
}

describe('phoneIdOf', () => {
  it('matches the hash the apps compute (sha256 of "pb/phone/v1:" + last 10 digits)', () => {
    expect(phoneIdOf('+91 98765-43210')).toBe(
      createHash('sha256').update('pb/phone/v1:9876543210').digest('base64'),
    );
    expect(phoneIdOf('09876543210')).toBe(phoneIdOf('+919876543210'));
  });
});

describe('VerificationService', () => {
  it('is off until the number and the webhook secret are configured', async () => {
    const { service } = setup({});
    expect((await service.startChallenge(USER)).code).toBe('VERIFICATION_NOT_CONFIGURED');
    expect((await service.handleInboundSms(SECRET, NUMBER, 'PB-AAAAAAAA')).code).toBe(
      'VERIFICATION_NOT_CONFIGURED',
    );
    expect(
      (
        await setup({
          VERIFICATION_PHONE_NUMBER: '+91',
          VERIFICATION_WEBHOOK_SECRET: '',
        }).service.startChallenge(USER)
      ).code,
    ).toBe('VERIFICATION_NOT_CONFIGURED');
  });

  it('starts a challenge: needs a registered phone, stores only a hash, tells the user what to send', async () => {
    const { service, state } = setup();
    const started = await service.startChallenge(USER);
    expect(started.success).toBe(true);
    expect(started.data.sendTo).toBe('+911111111111');
    expect(started.data.message).toMatch(/^PB-[A-HJ-NP-Z2-9]{8}$/);
    expect(state.challenge.codeHash).toBe(hashToken(started.data.message.slice(3)));
    expect(Object.values(state.challenge).map(String).join(' ')).not.toContain(
      started.data.message.slice(3),
    );
    expect(state.challenge.expiresAt - state.challenge.createdAt).toBe(BigInt(CHALLENGE_TTL_MS));

    state.phone = null;
    expect((await service.startChallenge(USER)).code).toBe('PHONE_REQUIRED');
    state.user.isVerified = true;
    expect((await service.startChallenge(USER)).code).toBe('ALREADY_VERIFIED');
  });

  it('verifies when the code arrives from the number the phone key bundle is bound to', async () => {
    const { service, users, state } = setup();
    const { message } = (await service.startChallenge(USER)).data;
    const ok = await service.handleInboundSms(
      SECRET,
      '+919876543210',
      `hi ${message.toLowerCase()} thanks`,
    );
    expect(ok).toMatchObject({ success: true, data: { isVerified: true } });
    expect(users.markVerified).toHaveBeenCalledWith(USER);
    expect(state.challenge).toBeNull(); // single use
    expect((await service.handleInboundSms(SECRET, '+919876543210', message)).code).toBe(
      'VERIFICATION_FAILED',
    );
  });

  it('refuses a wrong secret, a different sender number, a wrong or expired code', async () => {
    const { service, users, state } = setup();
    const { message } = (await service.startChallenge(USER)).data;
    expect((await service.handleInboundSms('nope', NUMBER, message)).code).toBe(
      'UNAUTHORIZED_WEBHOOK',
    );
    expect((await service.handleInboundSms(undefined, NUMBER, message)).code).toBe(
      'UNAUTHORIZED_WEBHOOK',
    );
    expect((await service.handleInboundSms(SECRET, '+919000000000', message)).code).toBe(
      'VERIFICATION_FAILED',
    ); // someone else's SIM
    expect((await service.handleInboundSms(SECRET, NUMBER, 'PB-AAAAAAAA')).code).toBe(
      'VERIFICATION_FAILED',
    );
    expect((await service.handleInboundSms(SECRET, NUMBER, 'just chatting')).code).toBe(
      'VERIFICATION_FAILED',
    );
    state.challenge.expiresAt = BigInt(Date.now() - 1);
    expect((await service.handleInboundSms(SECRET, NUMBER, message)).code).toBe(
      'VERIFICATION_FAILED',
    );
    expect(users.markVerified).not.toHaveBeenCalled();
  });
});
