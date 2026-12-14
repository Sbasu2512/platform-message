import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { UserController } from './user.controller.js';
import { UserService } from './users.service.js';

const ID = '7f0c1b0e-6d5a-4b0e-9a57-0d3f2b6f4a11';

describe('UserController (HTTP, service mocked)', () => {
  let app: INestApplication;
  const users = {
    createUser: vi.fn(),
    checkUsername: vi.fn(),
    getUserById: vi.fn(),
    updateDisplayName: vi.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [UserController],
      providers: [{ provide: UserService, useValue: users }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it('POST /user creates with 201 and passes trimmed input on', async () => {
    users.createUser.mockResolvedValue({ success: true, data: { username: 'anna' } });
    const res = await request(app.getHttpServer())
      .post('/user')
      .send({ username: ' anna ', displayName: ' Anna ' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      success: true,
      status_code: 201,
      service: 'platform-message-api-user',
    });
    expect(users.createUser).toHaveBeenCalledWith('anna', 'Anna');
  });

  it('POST /user answers 409 with suggestions when the name is taken', async () => {
    users.createUser.mockResolvedValue({
      success: false,
      code: 'USERNAME_TAKEN',
      error: 'taken',
      data: ['anna_'],
    });
    const res = await request(app.getHttpServer())
      .post('/user')
      .send({ username: 'anna', displayName: 'A' });
    expect(res.status).toBe(409);
    expect(res.body.data).toEqual(['anna_']);
  });

  it('POST /user rejects bad or unknown input with 400 before the service runs', async () => {
    const bad = [
      { username: 'a b', displayName: 'A' },
      { username: 'anna' },
      { username: 'anna', displayName: 'A', admin: true },
    ];
    for (const body of bad)
      expect((await request(app.getHttpServer()).post('/user').send(body)).status).toBe(400);
    expect(users.createUser).not.toHaveBeenCalled();
  });

  it('GET /user/username/:name/availability', async () => {
    users.checkUsername.mockResolvedValue({ success: true, data: { available: true } });
    const res = await request(app.getHttpServer()).get('/user/username/Anna/availability');
    expect(res.status).toBe(200);
    expect(users.checkUsername).toHaveBeenCalledWith('Anna');
    users.checkUsername.mockResolvedValue({
      success: false,
      code: 'INVALID_USERNAME',
      error: 'bad',
    });
    expect((await request(app.getHttpServer()).get('/user/username/x/availability')).status).toBe(
      400,
    );
  });

  it('GET /user/:id returns 200, 404, and 400 for a malformed id', async () => {
    users.getUserById.mockResolvedValue({ success: true, data: { id: ID } });
    expect((await request(app.getHttpServer()).get(`/user/${ID}`)).status).toBe(200);
    users.getUserById.mockResolvedValue({ success: false, code: 'USER_NOT_FOUND', error: 'no' });
    expect((await request(app.getHttpServer()).get(`/user/${ID}`)).status).toBe(404);
    expect((await request(app.getHttpServer()).get('/user/not-a-uuid')).status).toBe(400);
  });

  it('PATCH /user/:id changes the display name', async () => {
    users.updateDisplayName.mockResolvedValue({ success: true, data: { displayName: 'New' } });
    const res = await request(app.getHttpServer())
      .patch(`/user/${ID}`)
      .send({ displayName: ' New ' });
    expect(res.status).toBe(200);
    expect(users.updateDisplayName).toHaveBeenCalledWith(ID, 'New');
    expect(
      (await request(app.getHttpServer()).patch(`/user/${ID}`).send({ displayName: '' })).status,
    ).toBe(400);
  });
});
