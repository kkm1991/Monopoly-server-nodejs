import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isTicketFormat, hashCode } from '../ticketStore.js';
import { verifyInternalRequest } from '../internalAuth.js';
import { authorizePlayerAction, ownsPlayer } from '../socketIdentity.js';

const VALID_TICKET = 'A'.repeat(43);

describe('ticket format gate (M2a)', () => {
  it('accepts exactly 43 base64url characters', () => {
    expect(isTicketFormat(VALID_TICKET)).toBe(true);
    expect(isTicketFormat('a-b_C'.padEnd(43, 'x'))).toBe(true);
  });

  it('rejects short, long, empty and non-string tickets', () => {
    expect(isTicketFormat('')).toBe(false);
    expect(isTicketFormat('A'.repeat(42))).toBe(false);
    expect(isTicketFormat('A'.repeat(44))).toBe(false);
    expect(isTicketFormat('A'.repeat(42) + '+')).toBe(false);
    expect(isTicketFormat(undefined)).toBe(false);
    expect(isTicketFormat(null)).toBe(false);
    expect(isTicketFormat(42)).toBe(false);
    expect(isTicketFormat({})).toBe(false);
  });

  it('rejects a missing ticket outright (no anonymous fallback)', () => {
    for (const missing of [undefined, null, '']) {
      expect(isTicketFormat(missing)).toBe(false);
    }
  });
});

describe('ticket hashing (M2a)', () => {
  it('produces a 64-character hex digest', () => {
    const digest = hashCode(VALID_TICKET);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest.length).toBe(64);
  });

  it('matches an independent SHA-256 of the raw value', () => {
    expect(hashCode('ticket-under-test')).toBe(
      createHash('sha256').update('ticket-under-test', 'utf8').digest('hex'),
    );
  });

  it('is deterministic and collision-resistant across distinct inputs', () => {
    expect(hashCode(VALID_TICKET)).toBe(hashCode(VALID_TICKET));
    expect(hashCode('A'.repeat(43))).not.toBe(hashCode('A'.repeat(42) + 'B'));
  });
});

describe('ticket consumption SQL (M2a)', () => {
  const source = readFileSync(new URL('../ticketStore.ts', import.meta.url), 'utf8');

  it('consumes in a single statement that only ever claims a live, unused row', () => {
    expect(source).toContain('SET consumed_at = NOW()');
    expect(source).toMatch(/consumed_at IS NULL/);
    expect(source).toMatch(/expires_at > NOW\(\)/);
    expect(source).toMatch(/RETURNING user_id/);
  });

  it('fails closed when the database is unavailable', () => {
    // The catch branch must return a rejection, never `ok: true`.
    expect(source).toMatch(/reason: 'unavailable'/);
  });

  it('never writes the raw ticket anywhere', () => {
    // Only the hash reaches the database.
    expect(source).not.toMatch(/INSERT[\s\S]*token_hash/i);
    expect(source).toContain('hashCode(rawTicket)');
  });
});

describe('internal server-to-server auth (M2a)', () => {
  const KEY = 'server-api-key-for-tests';

  it('accepts the configured key with a requester uid', () => {
    const result = verifyInternalRequest(KEY, KEY, 'user-123');
    expect(result.ok).toBe(true);
    expect(result.requesterUid).toBe('user-123');
  });

  it('rejects a wrong, empty or missing key', () => {
    for (const provided of ['wrong', '', undefined, null, 42]) {
      const result = verifyInternalRequest(provided as any, KEY, 'user-123');
      expect(result.ok).toBe(false);
      expect(result.status).toBe(401);
    }
  });

  it('fails closed when the server key is not configured', () => {
    for (const configured of [undefined, null, '']) {
      const result = verifyInternalRequest('anything', configured as any, 'user-123');
      expect(result.ok).toBe(false);
    }
  });

  it('rejects a missing or malformed requester uid', () => {
    for (const uid of ['', '   ', undefined, null, 'x'.repeat(200)]) {
      const result = verifyInternalRequest(KEY, KEY, uid);
      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
    }
  });
});

describe('per-event identity enforcement (M2a)', () => {
  const players = [{ uid: 'alice' }, { uid: 'bob' }];

  it('allows an authenticated player to act for themselves', () => {
    const result = authorizePlayerAction('alice', players, 'alice');
    expect(result.ok).toBe(true);
    expect(result.uid).toBe('alice');
  });

  it('allows acting without repeating the uid in the payload', () => {
    expect(authorizePlayerAction('alice', players, undefined).ok).toBe(true);
  });

  it('refuses one player acting for another', () => {
    const result = authorizePlayerAction('alice', players, 'bob');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('forbidden');
  });

  it('refuses an unauthenticated socket', () => {
    for (const uid of [undefined, '', null]) {
      const result = authorizePlayerAction(uid as any, players, 'alice');
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('unauthenticated');
    }
  });

  it('refuses a user who is not a player in this room', () => {
    const result = authorizePlayerAction('mallory', players, 'mallory');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('forbidden');
  });

  it('ownsPlayer mirrors the same rule', () => {
    expect(ownsPlayer('alice', players)).toBe(true);
    expect(ownsPlayer('mallory', players)).toBe(false);
    expect(ownsPlayer(undefined, players)).toBe(false);
  });
});
