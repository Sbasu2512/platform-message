import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const yamlContent = readFileSync(
  new URL('../../strings/en-US.yaml', import.meta.url),
  'utf8',
);

const messages = parse(yamlContent) as Record<string, string>;

@Injectable()
export class StringUtil {
  static get(key: keyof typeof messages): string {
    const message = messages[key];

    if (typeof message !== 'string') {
      throw new Error(`Missing string: ${key}`);
    }

    return message;
  }
}