import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ChatSettings } from './chat.settings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TooLargeError extends Error {}

/** Encrypted files on disk (a directory; on Hugging Face Spaces, the mounted bucket path). Names are uuids only. */
@Injectable()
export class MediaStorage {
  constructor(private readonly settings: ChatSettings) {}

  private file(id: string): string {
    if (!UUID.test(id)) throw new Error('Bad media id.');
    return path.join(path.resolve(this.settings.mediaDir), id.toLowerCase());
  }

  /** Streams to a temporary file while counting and hashing, then renames it into place. */
  async write(
    id: string,
    source: Readable,
    maxBytes: number,
  ): Promise<{ size: number; sha256: string }> {
    const target = this.file(id);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temp = `${target}.part`;
    const hash = createHash('sha256');
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > maxBytes) return done(new TooLargeError());
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(source, counter, createWriteStream(temp, { mode: 0o600 }));
      await fs.rename(temp, target);
      return { size, sha256: hash.digest('hex') };
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }

  async open(id: string): Promise<{ stream: Readable; size: number } | null> {
    try {
      const file = this.file(id);
      const { size } = await fs.stat(file);
      return { stream: createReadStream(file), size };
    } catch {
      return null;
    }
  }

  async remove(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
  }
}
