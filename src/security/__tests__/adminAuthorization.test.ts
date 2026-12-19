import { describe, it, expect } from 'vitest';
import {
  AdminPushAuthorizer,
  keysMatch,
  sanitizeNotification,
  isValidTargetUserId,
} from '../adminAuthorization.js';

const KEY = 'test-admin-key-do-not-use-in-prod';

const validNotification = { type: 'announcement', title: 'Maintenance', message: 'Server restarts at 02:00' };

const make = (overrides: any = {}) =>
  new AdminPushAuthorizer({ adminKey: KEY, maxPerWindow: 100, windowMs: 60000, ...overrides });

describe('keysMatch (P2-02)', () => {
  it('accepts an identical key', () => {
    expect(keysMatch(KEY, KEY)).toBe(true);
  });

  it('rejects a different key of the same length', () => {
    expect(keysMatch('test-admin-key-do-not-use-in-proX', KEY)).toBe(false);
  });

  it('rejects a key that is a prefix of the real key', () => {
    expect(keysMatch(KEY.slice(0, 10), KEY)).toBe(false);
  });

  it('rejects empty, missing and non-string input', () => {
    expect(keysMatch('', KEY)).toBe(false);
    expect(keysMatch(undefined, KEY)).toBe(false);
    expect(keysMatch(null, KEY)).toBe(false);
    expect(keysMatch(123, KEY)).toBe(false);
    expect(keysMatch({}, KEY)).toBe(false);
  });

  it('refuses to match when the configured key is empty (fail closed)', () => {
    expect(keysMatch('', '')).toBe(false);
  });
});

describe('sanitizeNotification (P2-02)', () => {
  it('keeps the expected fields', () => {
    const result = sanitizeNotification({ ...validNotification, isForced: true });
    expect(result).toEqual({
      type: 'announcement',
      title: 'Maintenance',
      message: 'Server restarts at 02:00',
      isForced: true,
    });
  });

  it('trims strings and turns an empty message into null', () => {
    const result = sanitizeNotification({ type: ' ann ', title: '  T  ', message: '   ' });
    expect(result).toEqual({ type: 'ann', title: 'T', message: null, isForced: false });
  });

  it('drops unknown top-level fields', () => {
    const result = sanitizeNotification({ ...validNotification, isAdmin: true, coins: 999999 });
    expect(result).toEqual({
      type: 'announcement',
      title: 'Maintenance',
      message: 'Server restarts at 02:00',
      isForced: false,
    });
  });

  it('keeps plain-object data but rejects arrays', () => {
    expect((sanitizeNotification({ ...validNotification, data: { a: 1 } }) as any).data).toEqual({ a: 1 });
    expect((sanitizeNotification({ ...validNotification, data: [1, 2] }) as any).data).toBeUndefined();
  });

  it('rejects missing or non-string type and title', () => {
    expect(sanitizeNotification({ title: 'x' })).toBeNull();
    expect(sanitizeNotification({ type: 'x' })).toBeNull();
    expect(sanitizeNotification({ type: 42, title: 'x' })).toBeNull();
    expect(sanitizeNotification({ type: 'x', title: 42 })).toBeNull();
  });

  it('rejects empty and oversized values', () => {
    expect(sanitizeNotification({ type: '   ', title: 'x' })).toBeNull();
    expect(sanitizeNotification({ type: 'x'.repeat(51), title: 'x' })).toBeNull();
    expect(sanitizeNotification({ type: 'x', title: 'x'.repeat(201) })).toBeNull();
    expect(sanitizeNotification({ type: 'x', title: 'y', message: 'z'.repeat(2001) })).toBeNull();
  });

  it('rejects a non-string, non-null message', () => {
    expect(sanitizeNotification({ type: 'x', title: 'y', message: 123 })).toBeNull();
  });

  it('rejects non-objects', () => {
    for (const value of [null, undefined, 'text', 42, [], true]) {
      expect(sanitizeNotification(value)).toBeNull();
    }
  });
});

describe('isValidTargetUserId (P2-02)', () => {
  it('accepts a normal uid', () => {
    expect(isValidTargetUserId('3f1a9c2e-0b7d-4a11-9e33-2c6f8a1d5b70')).toBe(true);
  });

  it('rejects empty, blank, oversized and non-string values', () => {
    expect(isValidTargetUserId('')).toBe(false);
    expect(isValidTargetUserId('   ')).toBe(false);
    expect(isValidTargetUserId('x'.repeat(129))).toBe(false);
    expect(isValidTargetUserId(null)).toBe(false);
    expect(isValidTargetUserId(42)).toBe(false);
  });
});