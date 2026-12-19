import { describe, it, expect } from 'vitest';
import { AdminPushAuthorizer } from '../adminAuthorization.js';

/**
 * M2a: identity and authority moved out of this module (socket ticket + DB
 * `users.role`). What is tested here is what remains and was always M1's job:
 * payload hardening and rate limiting, now gated on a caller-supplied authority
 * flag that only the socket layer can set.
 */
const goodPayload = (extra: any = {}) => ({
  targetUserId: null,
  notification: { type: 'announcement', title: 'Maintenance', message: 'Down for 10 min' },
  ...extra,
});

describe('AdminPushAuthorizer.authorize - negative cases (M2a)', () => {
  it('rejects a caller that is not an admin', () => {
    const auth = new AdminPushAuthorizer();
    const outcome = auth.authorize(goodPayload(), false);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('unauthorized');
  });

  it('rejects an empty payload and a non-object payload from a non-admin', () => {
    const auth = new AdminPushAuthorizer();
    for (const payload of [undefined, null, 'text', 42, [], true]) {
      expect(auth.authorize(payload, false).reason).toBe('unauthorized');
    }
  });

  it('ignores a client-supplied adminKey, isAdmin or role', () => {
    // There is no key to present any more; those fields are simply unused.
    const auth = new AdminPushAuthorizer();
    const outcome = auth.authorize(
      goodPayload({ adminKey: 'myanmarpoly-admin-2026', isAdmin: true, role: 'admin' }),
      false,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('unauthorized');
  });

  it('rejects malformed notifications even for an admin', () => {
    const auth = new AdminPushAuthorizer();
    expect(auth.authorize(goodPayload({ notification: null }), true).reason).toBe('invalid-notification');
    expect(auth.authorize(goodPayload({ notification: { title: 'no type' } }), true).reason).toBe('invalid-notification');
    expect(
      auth.authorize(goodPayload({ notification: { type: 'x', title: 'x'.repeat(500) } }), true).reason,
    ).toBe('invalid-notification');
  });

  it('rejects an invalid target uid', () => {
    const auth = new AdminPushAuthorizer();
    expect(auth.authorize(goodPayload({ targetUserId: '' }), true).reason).toBe('invalid-target');
    expect(auth.authorize(goodPayload({ targetUserId: 42 }), true).reason).toBe('invalid-target');
    expect(auth.authorize(goodPayload({ targetUserId: 'x'.repeat(500) }), true).reason).toBe('invalid-target');
  });
});

describe('AdminPushAuthorizer.authorize - authorized cases (M2a)', () => {
  it('allows a broadcast for an admin', () => {
    const auth = new AdminPushAuthorizer();
    const outcome = auth.authorize(goodPayload(), true);
    expect(outcome.ok).toBe(true);
    expect(outcome.scope).toBe('broadcast');
  });

  it('allows a targeted notification and classifies the scope', () => {
    const auth = new AdminPushAuthorizer();
    const outcome = auth.authorize(goodPayload({ targetUserId: 'user-123' }), true);
    expect(outcome.ok).toBe(true);
    expect(outcome.scope).toBe('user');
  });

  it('treats a missing target as a broadcast', () => {
    const auth = new AdminPushAuthorizer();
    const payload = goodPayload();
    delete (payload as any).targetUserId;
    expect(auth.authorize(payload, true).scope).toBe('broadcast');
  });
});

describe('AdminPushAuthorizer rate limiting (M1 preserved)', () => {
  it('allows exactly N broadcasts per window and then refuses', () => {
    const now = 1_000_000;
    const auth = new AdminPushAuthorizer({ maxPerWindow: 3, windowMs: 60_000, now: () => now });

    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
    expect(auth.authorize(goodPayload(), true).ok).toBe(true);

    const denied = auth.authorize(goodPayload(), true);
    expect(denied.ok).toBe(false);
    expect(denied.reason).toBe('rate-limited');
  });

  it('resets once the window elapses', () => {
    let now = 1_000_000;
    const auth = new AdminPushAuthorizer({ maxPerWindow: 1, windowMs: 60_000, now: () => now });

    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
    expect(auth.authorize(goodPayload(), true).reason).toBe('rate-limited');
    now += 60_000;
    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
  });

  it('does not let a rejected caller consume the quota', () => {
    const auth = new AdminPushAuthorizer({ maxPerWindow: 2 });
    for (let i = 0; i < 10; i++) {
      expect(auth.authorize(goodPayload(), false).reason).toBe('unauthorized');
    }
    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
    expect(auth.authorize(goodPayload(), true).ok).toBe(true);
  });
});
