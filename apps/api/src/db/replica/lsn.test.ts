import { describe, expect, it } from 'vitest';
import { hasReplayed, parseLsn } from './lsn.js';

describe('LSN', () => {
  it('orders positions by both halves', () => {
    expect(parseLsn('0/16B3748')).toBe(0x16b3748n);
    expect(parseLsn('1/0')).toBe(1n << 32n);
    expect(hasReplayed('1/0', '0/FFFFFFFF')).toBe(true);
    expect(hasReplayed('0/16B3748', '0/16B3748')).toBe(true);
    expect(hasReplayed('0/16B3747', '0/16B3748')).toBe(false);
  });

  it('refuses malformed values instead of guessing', () => {
    expect(() => parseLsn('16B3748')).toThrow(/Invalid LSN/);
  });
});
