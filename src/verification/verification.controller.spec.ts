import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';

const ID = '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11';

describe('VerificationController (HTTP, service mocked)', () => {
  let app: INestApplication;
  const svc = { startChallenge: vi.fn(), handleInboundSms: vi.fn() };
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VerificationController],
      providers: [{ provide: VerificationService, useValue: svc }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it('POST /user/:id/verification returns 201, or the right error status', async () => {
    svc.startChallenge.mockResolvedValue({ success: true, data: { message: 'PB-X' } });
    expect((await request(app.getHttpServer()).post(`/user/${ID}/verification`)).status).toBe(201);
    for (const [code, status] of [
      ['ALREADY_VERIFIED', 409],
      ['PHONE_REQUIRED', 409],
      ['VERIFICATION_NOT_CONFIGURED', 503],
      ['USER_NOT_FOUND', 404],
    ] as const) {
      svc.startChallenge.mockResolvedValue({ success: false, code, error: code });
      expect((await request(app.getHttpServer()).post(`/user/${ID}/verification`)).status).toBe(
        status,
      );
    }
    expect((await request(app.getHttpServer()).post('/user/nope/verification')).status).toBe(400);
  });

  it('POST /verification/inbound passes the secret header and maps results', async () => {
    svc.handleInboundSms.mockResolvedValue({ success: true, data: {} });
    const ok = await request(app.getHttpServer())
      .post('/verification/inbound')
      .set('X-Webhook-Secret', 's3')
      .send({ from: '+911234567890', body: 'PB-AAAAAAAA' });
    expect(ok.status).toBe(200);
    expect(svc.handleInboundSms).toHaveBeenCalledWith('s3', '+911234567890', 'PB-AAAAAAAA');
    svc.handleInboundSms.mockResolvedValue({
      success: false,
      code: 'UNAUTHORIZED_WEBHOOK',
      error: 'x',
    });
    expect(
      (
        await request(app.getHttpServer())
          .post('/verification/inbound')
          .send({ from: '+911234567890', body: 'x' })
      ).status,
    ).toBe(401);
    expect(
      (await request(app.getHttpServer()).post('/verification/inbound').send({ body: 'x' })).status,
    ).toBe(400);
  });
});
