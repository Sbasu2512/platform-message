import { createPrivateKey, generateKeyPairSync, sign, randomBytes, createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { hashToken } from '../user/users.service.js';
import {
  DeviceService,
  MAX_LINKED_DESKTOPS,
  MAX_PROOF_LIFETIME_MS,
  bundleText,
  linkText,
  revokeText,
} from './device.service.js';
import type { RegisterDeviceDto } from './dto/device.dto.js';

// ---- helpers that act like the apps -------------------------------------------------------------
function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signPub = publicKey
    .export({ type: 'spki', format: 'der' })
    .subarray(-32)
    .toString('base64');
  return {
    signPub,
    boxPub: randomBytes(32).toString('base64'),
    prekey: { id: randomBytes(16).toString('hex'), pub: randomBytes(32).toString('base64') },
    sign: (text: string) =>
      sign(
        null,
        Buffer.from(text),
        createPrivateKey(privateKey.export({ type: 'pkcs8', format: 'pem' })),
      ).toString('base64'),
  };
}
type Id = ReturnType<typeof identity>;
const PHONE_ID = createHash('sha256').update('pb/phone/v1:9876543210').digest('base64');

function bundle(id: Id, phoneId = PHONE_ID) {
  const b = { phoneId, signPub: id.signPub, boxPub: id.boxPub, prekey: id.prekey, sig: '' };
  return { ...b, sig: id.sign(bundleText(b)) };
}
const USER = '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11';
const TOKEN = 'a-registration-token-of-enough-length';
const phoneDto = (id: Id, token = TOKEN): RegisterDeviceDto => ({
  kind: 'PHONE',
  name: 'Pixel',
  bundle: bundle(id),
  registrationToken: token,
});
const at = (ms: number) => new Date(ms).toISOString();
const inFive = () => at(Date.now() + 5 * 60_000);

// ---- a tiny in-memory stand-in for the two tables ----------------------------------------------
function fakePrisma() {
  const devices: any[] = [];
  const users: any[] = [
    {
      id: USER,
      username: 'anna',
      registrationTokenHash: hashToken(TOKEN),
      registrationTokenExpiresAt: BigInt(Date.now() + 60_000),
    },
  ];
  const match = (row: any, where: any): boolean =>
    Object.entries(where).every(([k, v]) =>
      k === 'OR' ? (v as any[]).some((w) => match(row, w)) : row[k] === v,
    );
  const dup = () =>
    new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' });
  let n = 0;
  const device = {
    findFirst: async ({ where }: any) => devices.find((d) => match(d, where)) ?? null,
    findUnique: async ({ where }: any) => devices.find((d) => match(d, where)) ?? null,
    findMany: async ({ where }: any) => devices.filter((d) => match(d, where)),
    count: async ({ where }: any) => devices.filter((d) => match(d, where)).length,
    create: async ({ data }: any) => {
      if (devices.some((d) => d.signPub === data.signPub)) throw dup();
      if (
        data.kind === 'PHONE' &&
        devices.some((d) => d.userId === data.userId && d.kind === 'PHONE' && d.revokedAt === null)
      )
        throw dup();
      const row = {
        id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
        linkedPhoneId: null,
        lastSeenAt: null,
        revokedAt: null,
        ...data,
      };
      devices.push(row);
      return row;
    },
    updateMany: async ({ where, data }: any) => {
      const rows = devices.filter((d) => match(d, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    },
  };
  const user = {
    findUnique: async ({ where }: any) => users.find((u) => match(u, where)) ?? null,
    update: async ({ where, data }: any) =>
      Object.assign(
        users.find((u) => match(u, where)),
        data,
      ),
  };
  return {
    devices,
    users,
    prisma: { device, user, $transaction: (ops: Promise<unknown>[]) => Promise.all(ops) },
  };
}

function setup() {
  const fake = fakePrisma();
  return { ...fake, service: new DeviceService(fake.prisma as never) };
}

describe('DeviceService', () => {
  it('registers the first phone with the sign-up token, which then stops working', async () => {
    const { service, users } = setup();
    const phone = identity();
    const result = await service.registerDevice(USER, phoneDto(phone));
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      kind: 'PHONE',
      deviceId: phone.signPub,
      bundle: { signPub: phone.signPub, phoneId: PHONE_ID },
    });
    expect(users[0].registrationTokenHash).toBeNull();
    expect((await service.registerDevice(USER, phoneDto(identity()))).code).toBe(
      'INVALID_REGISTRATION_TOKEN',
    );
  });

  it('refuses a phone without the right token, an expired token, or an unknown user', async () => {
    const { service, users } = setup();
    expect((await service.registerDevice(USER, phoneDto(identity(), 'x'.repeat(30)))).code).toBe(
      'INVALID_REGISTRATION_TOKEN',
    );
    expect(
      (
        await service.registerDevice(USER, {
          ...phoneDto(identity()),
          registrationToken: undefined,
        })
      ).code,
    ).toBe('INVALID_REGISTRATION_TOKEN');
    users[0].registrationTokenExpiresAt = BigInt(Date.now() - 1);
    expect((await service.registerDevice(USER, phoneDto(identity()))).code).toBe(
      'INVALID_REGISTRATION_TOKEN',
    );
    expect(
      (await service.registerDevice('11111111-1111-4111-8111-111111111111', phoneDto(identity())))
        .code,
    ).toBe('USER_NOT_FOUND');
  });

  it('rejects a bundle whose signature was not made by its own key', async () => {
    const { service } = setup();
    const phone = identity();
    const forged = phoneDto(phone);
    forged.bundle.sig = identity().sign(bundleText(forged.bundle)); // signed by somebody else
    expect((await service.registerDevice(USER, forged)).code).toBe('INVALID_BUNDLE');
    const tampered = phoneDto(phone);
    tampered.bundle.boxPub = randomBytes(32).toString('base64'); // changed after signing
    expect((await service.registerDevice(USER, tampered)).code).toBe('INVALID_BUNDLE');
    const short = phoneDto(phone);
    short.bundle.signPub = Buffer.alloc(31).toString('base64');
    expect((await service.registerDevice(USER, short)).code).toBe('INVALID_BUNDLE');
  });

  it('allows only one active phone, and the same key only once', async () => {
    const { service, users } = setup();
    const phone = identity();
    await service.registerDevice(USER, phoneDto(phone));
    users[0].registrationTokenHash = hashToken(TOKEN); // pretend a second token exists
    users[0].registrationTokenExpiresAt = BigInt(Date.now() + 60_000);
    expect((await service.registerDevice(USER, phoneDto(identity()))).code).toBe(
      'PHONE_ALREADY_REGISTERED',
    );
    expect((await service.registerDevice(USER, phoneDto(phone))).code).toBe(
      'PHONE_ALREADY_REGISTERED',
    );
  });

  async function withPhone() {
    const ctx = setup();
    const phone = identity();
    const registered = await ctx.service.registerDevice(USER, phoneDto(phone));
    return { ...ctx, phone, phoneRow: registered.data };
  }
  const desktopDto = (
    phone: Id,
    desktop: Id,
    over: Partial<RegisterDeviceDto> = {},
    expires: string = inFive(),
  ): RegisterDeviceDto => ({
    kind: 'DESKTOP',
    name: 'Fedora PC',
    bundle: bundle(desktop),
    linkProof: { expires, sig: phone.sign(linkText(USER, desktop.signPub, expires)) },
    ...over,
  });

  it("links a desktop only with the phone's signed approval", async () => {
    const { service, phone, phoneRow } = await withPhone();
    const desktop = identity();
    const ok = await service.registerDevice(USER, desktopDto(phone, desktop));
    expect(ok.success).toBe(true);
    expect(ok.data).toMatchObject({ kind: 'DESKTOP', linkedPhoneId: phoneRow.id });

    const other = identity();
    expect(
      (await service.registerDevice(USER, { ...desktopDto(phone, other), linkProof: undefined }))
        .code,
    ).toBe('INVALID_LINK_PROOF');
    // approval made by another key
    expect((await service.registerDevice(USER, desktopDto(identity(), other))).code).toBe(
      'INVALID_LINK_PROOF',
    );
    // approval made for a different desktop key cannot be reused
    const stolen = desktopDto(phone, identity()).linkProof;
    expect(
      (await service.registerDevice(USER, { ...desktopDto(phone, other), linkProof: stolen })).code,
    ).toBe('INVALID_LINK_PROOF');
    // expired or too far in the future
    expect(
      (await service.registerDevice(USER, desktopDto(phone, other, {}, at(Date.now() - 1000))))
        .code,
    ).toBe('INVALID_LINK_PROOF');
    expect(
      (
        await service.registerDevice(
          USER,
          desktopDto(phone, other, {}, at(Date.now() + MAX_PROOF_LIFETIME_MS + 60_000)),
        )
      ).code,
    ).toBe('INVALID_LINK_PROOF');
  });

  it('needs an active phone, the same phone number, and respects the desktop limit', async () => {
    const none = setup();
    const lonely = identity();
    expect((await none.service.registerDevice(USER, desktopDto(identity(), lonely))).code).toBe(
      'PHONE_REQUIRED',
    );

    const { service, phone } = await withPhone();
    const otherNumber = identity();
    const wrongPhoneId = {
      ...desktopDto(phone, otherNumber),
      bundle: bundle(otherNumber, createHash('sha256').update('another number').digest('base64')),
    };
    expect((await service.registerDevice(USER, wrongPhoneId)).code).toBe('INVALID_BUNDLE');

    for (let i = 0; i < MAX_LINKED_DESKTOPS; i++)
      expect((await service.registerDevice(USER, desktopDto(phone, identity()))).success).toBe(
        true,
      );
    expect((await service.registerDevice(USER, desktopDto(phone, identity()))).code).toBe(
      'DEVICE_LIMIT_REACHED',
    );
  });

  it('lists only active devices, by id or username', async () => {
    const { service, phone } = await withPhone();
    await service.registerDevice(USER, desktopDto(phone, identity()));
    expect((await service.listDevices(USER)).data).toHaveLength(2);
    expect((await service.listDevicesByUsername('Anna')).data).toHaveLength(2);
    expect((await service.listDevicesByUsername('nobody')).code).toBe('USER_NOT_FOUND');
  });

  it('revokes a desktop by the phone or by itself; revoking the phone revokes its desktops', async () => {
    const { service, phone, phoneRow } = await withPhone();
    const d1 = identity();
    const d2 = identity();
    const row1 = (await service.registerDevice(USER, desktopDto(phone, d1))).data;
    const row2 = (await service.registerDevice(USER, desktopDto(phone, d2))).data;
    const proof = (signer: Id, deviceId: string, expires: string = inFive()) => ({
      expires,
      sig: signer.sign(revokeText(USER, deviceId, expires)),
    });

    expect((await service.revokeDevice(USER, row1.id, proof(identity(), row1.id))).code).toBe(
      'INVALID_SIGNATURE',
    ); // a stranger
    expect(
      (await service.revokeDevice(USER, row1.id, proof(phone, row1.id, at(Date.now() - 1)))).code,
    ).toBe('INVALID_SIGNATURE'); // expired
    expect((await service.revokeDevice(USER, row1.id, proof(phone, row2.id))).code).toBe(
      'INVALID_SIGNATURE',
    ); // signed for another device
    expect((await service.revokeDevice(USER, row1.id, proof(phone, row1.id))).data).toEqual({
      revoked: 1,
    }); // by the phone
    expect((await service.revokeDevice(USER, row2.id, proof(d2, row2.id))).data).toEqual({
      revoked: 1,
    }); // by itself
    expect((await service.revokeDevice(USER, row1.id, proof(phone, row1.id))).code).toBe(
      'DEVICE_NOT_FOUND',
    ); // already gone

    const d3 = identity();
    await service.registerDevice(USER, desktopDto(phone, d3));
    expect((await service.revokeDevice(USER, phoneRow.id, proof(phone, phoneRow.id))).data).toEqual(
      { revoked: 2 },
    ); // phone + d3
    expect((await service.listDevices(USER)).data).toHaveLength(0);
  });
});
