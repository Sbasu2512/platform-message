import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DeviceController } from './device.controller.js';
import { DeviceService } from './device.service.js';

const ID = '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11';
const key = 'A'.repeat(43) + '=';
const sig = 'A'.repeat(86) + '==';
const body = {
  kind: 'PHONE',
  name: ' Pixel ',
  registrationToken: 'x'.repeat(30),
  bundle: {
    phoneId: key,
    signPub: key,
    boxPub: key,
    prekey: { id: 'a'.repeat(32), pub: key },
    sig,
  },
};

describe('DeviceController (HTTP, service mocked)', () => {
  let app: INestApplication;
  const devices = {
    registerDevice: vi.fn(),
    listDevices: vi.fn(),
    listDevicesByUsername: vi.fn(),
    revokeDevice: vi.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DeviceController],
      providers: [{ provide: DeviceService, useValue: devices }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it('registers with 201 and maps service errors to HTTP statuses', async () => {
    devices.registerDevice.mockResolvedValue({ success: true, data: { id: 'd' } });
    const ok = await request(app.getHttpServer()).post(`/user/${ID}/devices`).send(body);
    expect(ok.status).toBe(201);
    expect(devices.registerDevice).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ name: 'Pixel' }),
    );
    for (const [code, status] of [
      ['INVALID_BUNDLE', 400],
      ['INVALID_REGISTRATION_TOKEN', 403],
      ['PHONE_ALREADY_REGISTERED', 409],
      ['USER_NOT_FOUND', 404],
    ] as const) {
      devices.registerDevice.mockResolvedValue({ success: false, code, error: code });
      expect(
        (await request(app.getHttpServer()).post(`/user/${ID}/devices`).send(body)).status,
      ).toBe(status);
    }
  });

  it('rejects malformed bundles and unknown fields before the service runs', async () => {
    const bad = [
      { ...body, kind: 'TABLET' },
      { ...body, bundle: { ...body.bundle, signPub: 'short' } },
      { ...body, bundle: { ...body.bundle, prekey: { id: 'nothex', pub: key } } },
      { ...body, extra: 1 },
    ];
    for (const b of bad)
      expect((await request(app.getHttpServer()).post(`/user/${ID}/devices`).send(b)).status).toBe(
        400,
      );
    expect(
      (await request(app.getHttpServer()).post('/user/not-a-uuid/devices').send(body)).status,
    ).toBe(400);
    expect(devices.registerDevice).not.toHaveBeenCalled();
  });

  it('lists devices by id and by username, and revokes with a signed proof', async () => {
    devices.listDevices.mockResolvedValue({ success: true, data: [] });
    devices.listDevicesByUsername.mockResolvedValue({ success: true, data: [] });
    expect((await request(app.getHttpServer()).get(`/user/${ID}/devices`)).status).toBe(200);
    expect((await request(app.getHttpServer()).get('/user/username/Anna/devices')).status).toBe(
      200,
    );
    expect(devices.listDevicesByUsername).toHaveBeenCalledWith('Anna');

    devices.revokeDevice.mockResolvedValue({
      success: false,
      code: 'INVALID_SIGNATURE',
      error: 'x',
    });
    const url = `/user/${ID}/devices/${ID}`;
    expect(
      (
        await request(app.getHttpServer())
          .delete(url)
          .send({ expires: new Date(Date.now() + 1000).toISOString(), sig })
      ).status,
    ).toBe(403);
    expect((await request(app.getHttpServer()).delete(url).send({ sig })).status).toBe(400);
    // epoch numbers and loosely written dates are no longer accepted, only the exact UTC form
    for (const expires of [
      Date.now() + 1000,
      '2026-12-14',
      '2026-12-14T08:12:00+05:30',
      '2026-12-14T08:12:00Z',
    ]) {
      expect((await request(app.getHttpServer()).delete(url).send({ expires, sig })).status).toBe(
        400,
      );
    }
  });
});
