import { randomUUID } from 'node:crypto';
import { Prisma } from '../../src/generated/prisma/client.js';

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('in' in cond) return cond.in.includes(value);
      if ('lt' in cond) return value < cond.lt;
      if ('has' in cond) return Array.isArray(value) && value.includes(cond.has);
    }
    return value === cond;
  });
}

class Table {
  rows: Row[] = [];
  constructor(
    private readonly db: FakePrisma,
    private readonly defaults: () => Row,
    private readonly unique: string[][] = [],
    private readonly relations: Record<string, string> = {},
  ) {}

  private withIncludes(row: Row, include?: Row): Row {
    if (!include) return row;
    const copy = { ...row };
    for (const key of Object.keys(include)) {
      const fk = this.relations[key];
      copy[key] = (this.db as any).device.rows.find((d: Row) => d.id === row[fk]);
    }
    return copy;
  }

  async findUnique({ where }: Row) {
    return this.rows.find((r) => matches(r, where)) ?? null;
  }
  async findFirst({ where, include }: Row) {
    const row = this.rows.find((r) => matches(r, where));
    return row ? this.withIncludes(row, include) : null;
  }
  async findMany({ where, orderBy, take, include }: Row = {}) {
    let out = this.rows.filter((r) => matches(r, where));
    if (orderBy) {
      const [[key, dir]] = Object.entries(orderBy) as [[string, string]];
      out = [...out].sort(
        (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === 'desc' ? -1 : 1),
      );
    }
    if (take) out = out.slice(0, take);
    return out.map((r) => this.withIncludes(r, include));
  }
  async count({ where }: Row = {}) {
    return this.rows.filter((r) => matches(r, where)).length;
  }
  async create({ data }: Row) {
    const row = { ...this.defaults(), ...data };
    for (const cols of this.unique)
      if (this.rows.some((r) => cols.every((c) => r[c] === row[c])))
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        });
    this.rows.push(row);
    return row;
  }
  async update({ where, data }: Row) {
    const row = this.rows.find((r) => matches(r, where));
    if (!row)
      throw new Prisma.PrismaClientKnownRequestError('Not found', {
        code: 'P2025',
        clientVersion: 'test',
      });
    Object.assign(row, data);
    return row;
  }
  async updateMany({ where, data }: Row) {
    const hit = this.rows.filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  }
  async delete({ where }: Row) {
    const i = this.rows.findIndex((r) => matches(r, where));
    if (i < 0)
      throw new Prisma.PrismaClientKnownRequestError('Not found', {
        code: 'P2025',
        clientVersion: 'test',
      });
    return this.rows.splice(i, 1)[0];
  }
  async deleteMany({ where }: Row = {}) {
    const keep = this.rows.filter((r) => !matches(r, where));
    const count = this.rows.length - keep.length;
    this.rows = keep;
    return { count };
  }
}

/** A small in-memory stand-in for the Prisma client, covering only what the chat code uses. */
export class FakePrisma {
  user = new Table(this, () => ({}));
  device = new Table(this, () => ({ id: randomUUID(), revokedAt: null }));
  envelope = new Table(
    this,
    () => ({ id: randomUUID(), mediaIds: [] }),
    [['senderDeviceId', 'clientId', 'recipientDeviceId']],
    { sender: 'senderDeviceId', recipient: 'recipientDeviceId' },
  );
  media = new Table(this, () => ({ referenced: false }));

  async $transaction(arg: ((tx: FakePrisma) => Promise<unknown>) | Promise<unknown>[]) {
    if (Array.isArray(arg)) return Promise.all(arg);
    // Roll back on failure, like a real transaction.
    const snapshot = {
      envelope: structuredClone(this.envelope.rows),
      media: structuredClone(this.media.rows),
    };
    try {
      return await arg(this);
    } catch (error) {
      this.envelope.rows = snapshot.envelope;
      this.media.rows = snapshot.media;
      throw error;
    }
  }
  async $disconnect() {}

  addUser(id: string) {
    this.user.rows.push({
      id,
      username: id,
      displayName: id,
      createdAt: 0n,
      updatedAt: 0n,
      lastLogin: null,
      isActive: false,
      isVerified: false,
      verifiedAt: null,
      registrationTokenHash: null,
      registrationTokenExpiresAt: null,
    });
  }
}
