import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const MAX_TARGETS = 50;
export const MAX_ENVELOPE_CHARS = 65_536;
export const MAX_MEDIA_PER_MESSAGE = 10;
export const MAX_SIGNAL_CHARS = 16_384;
/** An upload nobody sends within this time is deleted. */
export const ORPHAN_MEDIA_MS = 60 * 60_000;

/** Chat settings from the environment, with defaults. Read on use, so tests can change them. */
@Injectable()
export class ChatSettings {
  constructor(private readonly config: ConfigService) {}

  private number(key: string, fallback: number): number {
    const value = Number(this.config.get<string>(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  private list(key: string): string[] {
    return (this.config.get<string>(key) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  get messageTtlMs(): number {
    return this.number('MESSAGE_TTL_DAYS', 30) * 86_400_000;
  }
  get maxQueuedPerDevice(): number {
    return this.number('MAX_QUEUED_PER_DEVICE', 1000);
  }
  get mediaDir(): string {
    return this.config.get<string>('MEDIA_DIR')?.trim() || './data/media';
  }
  get mediaMaxBytes(): number {
    return this.number('MEDIA_MAX_BYTES', 104_857_600);
  }
  get maxPendingMedia(): number {
    return this.number('MAX_PENDING_MEDIA_PER_DEVICE', 20);
  }
  get callsEnabled(): boolean {
    return String(this.config.get('CALLS_ENABLED')).toLowerCase() === 'true';
  }
  get stunUrls(): string[] {
    return this.list('STUN_URLS');
  }
  get turnUrls(): string[] {
    return this.list('TURN_URLS');
  }
  get turnSecret(): string {
    return this.config.get<string>('TURN_SECRET') ?? '';
  }
  get turnTtlSeconds(): number {
    return this.number('TURN_CREDENTIAL_TTL_SECONDS', 3600);
  }
}
