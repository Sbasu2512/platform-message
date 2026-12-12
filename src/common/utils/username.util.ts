import { Injectable } from '@nestjs/common';
import { SuggestionOptions } from '../types.js';

@Injectable()
export class UsernameUtil {
  static normalize(username: string): string {
    return username.trim().toLowerCase();
  }

  static isValid(username: string): boolean {
    return username.length >= 3 && username.length <= 30 && /^[a-z0-9._]+$/.test(username);
  }

  static generateUsernameSuggestions(rawInput: string, options: SuggestionOptions = {}): string[] {
    const { count = 8, minLength = 3, maxLength = 30 } = options;

    // 1. Clean input and extract meaningful word/number tokens
    const cleaned = rawInput
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9._\s-]/g, '');

    const tokens = cleaned.split(/[._\s-]+/).filter((token) => token.length > 0);

    // Fallback if input had no valid alphanumeric characters
    if (tokens.length === 0) {
      tokens.push('user');
    }

    const joined = tokens.join('');
    const candidates = new Set<string>();

    const addCandidate = (value: string) => {
      // Trim trailing/leading dots or underscores and enforce length bounds
      const formatted = value.replace(/^[._]+|[._]+$/g, '').slice(0, maxLength);
      if (formatted.length >= minLength && formatted !== cleaned) {
        candidates.add(formatted);
      }
    };

    // 2. Separator variations (periods & underscores)
    if (tokens.length > 1) {
      addCandidate(tokens.join('.')); // john.doe
      addCandidate(tokens.join('_')); // john_doe
      addCandidate(joined); // johndoe
    } else {
      // Single-word separator variations
      addCandidate(`_${joined}`);
      addCandidate(`${joined}_`);
    }

    // 3. Abbreviations (initials + last name, first name + last initial, or shortened root)
    if (tokens.length > 1) {
      const first = tokens[0];
      const last = tokens[tokens.length - 1];
      const initials = tokens.map((t) => t[0]).join('');

      addCandidate(`${first[0]}.${last}`); // j.doe
      addCandidate(`${first[0]}_${last}`); // j_doe
      addCandidate(`${first}.${last[0]}`); // john.d
      addCandidate(`${first}_${last[0]}`); // john_d
      addCandidate(`${initials}_${last}`); // jd_doe
    } else if (joined.length > 5) {
      // Abbreviate a single long word (e.g., "alexander" -> "alex")
      const shortRoot = joined.slice(0, 4);
      addCandidate(`${shortRoot}_${joined.slice(-2)}`);
      addCandidate(`${shortRoot}.${Math.floor(10 + Math.random() * 89)}`);
    }

    // 4. Number variations (current year, 2-digit, and 3-digit numbers)
    const currentYear = new Date().getFullYear().toString().slice(-2); // e.g., "26"
    addCandidate(`${joined}${currentYear}`);
    addCandidate(`${joined}_${currentYear}`);
    addCandidate(`${joined}.${currentYear}`);

    // Fill remaining slots with randomized combinations
    const baseVariants = [
      joined,
      tokens.length > 1 ? tokens.join('_') : joined,
      tokens.length > 1 ? tokens.join('.') : joined,
    ];

    let safetyCounter = 0;
    while (candidates.size < count && safetyCounter < 50) {
      safetyCounter++;
      const base = baseVariants[safetyCounter % baseVariants.length];
      const randNum = Math.floor(10 + Math.random() * 990); // 10 to 999
      const separator = safetyCounter % 3 === 0 ? '_' : safetyCounter % 3 === 1 ? '.' : '';
      addCandidate(`${base}${separator}${randNum}`);
    }

    return Array.from(candidates).slice(0, count);
  }
}
