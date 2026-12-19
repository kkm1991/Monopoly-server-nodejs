import { describe, it, expect } from 'vitest';
import { isRoomHost, selectNextHost, authorizePlayerAction, ownsPlayer } from '../socketIdentity.js';

/**
 * M2a remediation — room ownership helpers.
 *
 * These are pure functions, so the real decision logic is exercised directly
 * (not just asserted against source text). The audit's central finding was that
 * "member" and "host" had been conflated; `isRoomHost` is the fix and these
 * tests pin the distinction.
 */

const room = (creatorUid: string | undefined, players: any[] = []) => ({ creatorUid, players });

describe('isRoomHost (H-1, H-2, M-1, M-2)', () => {
  it('accepts the creator', () => {
    expect(isRoomHost('host-1', room('host-1', [{ uid: 'host-1' }, { uid: 'member-1' }]))).toBe(true);
  });

  it('refuses a plain member of the same room', () => {
    // The exact exploit: a member is in `players`, so membership-based checks
    // passed. Host authority must not.
    expect(isRoomHost('member-1', room('host-1', [{ uid: 'host-1' }, { uid: 'member-1' }]))).toBe(false);
  });

  it('refuses a non-member', () => {
    expect(isRoomHost('stranger', room('host-1', [{ uid: 'host-1' }]))).toBe(false);
  });

  it('refuses unauthenticated, missing uid, missing room and missing creator', () => {
    expect(isRoomHost(undefined, room('host-1', [{ uid: 'host-1' }]))).toBe(false);
    expect(isRoomHost('', room('host-1', [{ uid: 'host-1' }]))).toBe(false);
    expect(isRoomHost('host-1', undefined)).toBe(false);
    expect(isRoomHost('host-1', room(undefined, [{ uid: 'host-1' }]))).toBe(false);
  });

  it('does not treat "first player" as host', () => {
    // A room whose creator is absent must NOT fall back to players[0].
    expect(isRoomHost('player-0', room('departed-host', [{ uid: 'player-0' }]))).toBe(false);
  });
});

describe('selectNextHost (L-4)', () => {
  const connected = (uid: string, extra: any = {}) => ({ uid, socketId: `sock-${uid}`, ...extra });

  it('promotes a remaining connected player', () => {
    expect(selectNextHost('host-1', [connected('member-1'), connected('member-2')])).toBe('member-1');
  });

  it('never promotes a bot', () => {
    const players = [{ uid: 'bot_1', socketId: 'bot', isBot: true }, connected('member-1')];
    expect(selectNextHost('host-1', players)).toBe('member-1');
  });

  it('returns null when only bots remain', () => {
    const players = [{ uid: 'bot_1', socketId: 'bot', isBot: true }, { uid: 'bot_2', socketId: 'bot', isBot: true }];
    expect(selectNextHost('host-1', players)).toBeNull();
  });

  it('skips disconnected, surrendered and bankrupt players', () => {
    const players = [
      connected('gone', { disconnected: true }),
      connected('quit', { surrendered: true }),
      connected('broke', { bankrupt: true }),
      { uid: 'nostick', socketId: '' },
      connected('ok'),
    ];
    expect(selectNextHost('host-1', players)).toBe('ok');
  });

  it('returns null when nobody is eligible', () => {
    expect(selectNextHost('host-1', [])).toBeNull();
    expect(selectNextHost('host-1', undefined)).toBeNull();
    expect(selectNextHost('host-1', [connected('gone', { disconnected: true })])).toBeNull();
  });

  it('never returns the departing host', () => {
    const result = selectNextHost('host-1', [connected('host-1')]);
    expect(result).toBeNull();
  });
});

describe('authorizePlayerAction still gates gameplay (regression)', () => {
  const players = [{ uid: 'p1' }, { uid: 'p2' }];

  it('allows acting for yourself and refuses acting for another', () => {
    expect(authorizePlayerAction('p1', players, 'p1').ok).toBe(true);
    expect(authorizePlayerAction('p1', players, 'p2').ok).toBe(false);
    expect(authorizePlayerAction('p1', players, undefined).ok).toBe(true);
  });

  it('refuses an unauthenticated socket', () => {
    expect(authorizePlayerAction(undefined, players, undefined).ok).toBe(false);
  });

  it('refuses a user who is not in the room', () => {
    expect(authorizePlayerAction('outsider', players, 'outsider').ok).toBe(false);
  });

  it('ownsPlayer mirrors the same rule', () => {
    expect(ownsPlayer('p1', players)).toBe(true);
    expect(ownsPlayer('outsider', players)).toBe(false);
  });
});
