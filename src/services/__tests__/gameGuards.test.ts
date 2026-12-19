import { describe, it, expect } from 'vitest';
import {
  verifyActiveTurn,
  claimGameStart,
  releaseGameStart,
  planEntryFees,
} from '../gameGuards.js';

/**
 * M4 reliability guards.
 *
 * R-1 and R-2 were both "the decision logic lived inline in an async handler and
 * was never exercised". The guards are extracted so the real branching is tested
 * directly instead of being asserted against source text.
 */

// ---------------------------------------------------------------------------
// R-1 — turn ownership
// ---------------------------------------------------------------------------

const table = () => [
  { uid: 'p1', isActive: true },
  { uid: 'p2', isActive: false },
];

describe('verifyActiveTurn (R-1)', () => {
  it('allows the active player to move', () => {
    const result = verifyActiveTurn('p1', table());
    expect(result.ok).toBe(true);
    expect(result.player.uid).toBe('p1');
  });

  it('refuses a non-active player', () => {
    const result = verifyActiveTurn('p2', table());
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('not-active');
  });

  it('refuses a player who is not in the room', () => {
    const result = verifyActiveTurn('stranger', table());
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('not-found');
  });

  it('fails closed when isActive is missing or not a boolean', () => {
    // A malformed room object must never grant a free move. These inputs are
    // deliberately ill-typed: the cast models data arriving outside the type
    // system, which is exactly what the guard defends against.
    expect(verifyActiveTurn('p1', [{ uid: 'p1' }]).ok).toBe(false);
    expect(verifyActiveTurn('p1', [{ uid: 'p1', isActive: 'true' } as any]).ok).toBe(false);
    expect(verifyActiveTurn('p1', [{ uid: 'p1', isActive: 1 } as any]).ok).toBe(false);
  });

  it('refuses an unauthenticated socket', () => {
    expect(verifyActiveTurn(undefined, table()).ok).toBe(false);
    expect(verifyActiveTurn('', table()).ok).toBe(false);
  });

  it('cannot be bypassed by a forged payload, since it only sees the server uid', () => {
    // The handler derives `uid` from authorizePlayerAction (the authenticated
    // socket), so a payload claiming p1 while p2 is active cannot reach here as
    // "p1 active": p2's socket is still p2, and p2 is not active.
    const forged = verifyActiveTurn('p2', table());
    expect(forged.ok).toBe(false);
    // And the reverse: naming the active player does not make *you* active.
    expect(verifyActiveTurn('p2', [{ uid: 'p1', isActive: true }, { uid: 'p2', isActive: false }]).ok).toBe(false);
  });

  it('leaves the player object untouched so a rejected move cannot mutate state', () => {
    const players = table();
    const snapshot = JSON.parse(JSON.stringify(players));
    verifyActiveTurn('p2', players);
    expect(players).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// R-2 — duplicate start
// ---------------------------------------------------------------------------

describe('claimGameStart (R-2)', () => {
  it('claims a room that is waiting and not already starting', () => {
    const starting = new Set<string>();
    const claim = claimGameStart('room-a', { status: 'waiting' }, starting);
    expect(claim.ok).toBe(true);
    expect(starting.has('room-a')).toBe(true);
  });

  it('rejects a second start while the first is still pending', () => {
    // The exact double-charge scenario: both events arrive before the awaits.
    const starting = new Set<string>();
    expect(claimGameStart('room-a', { status: 'waiting' }, starting).ok).toBe(true);
    const second = claimGameStart('room-a', { status: 'waiting' }, starting);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('already-starting');
  });

  it('rejects a room that is already in-game', () => {
    const starting = new Set<string>();
    const claim = claimGameStart('room-a', { status: 'in-game' }, starting);
    expect(claim.ok).toBe(false);
    expect(claim.reason).toBe('already-in-game');
  });

  it('rejects a completed room', () => {
    const claim = claimGameStart('room-a', { status: 'finished' }, new Set());
    expect(claim.ok).toBe(false);
    expect(claim.reason).toBe('already-in-game');
  });

  it('rejects a missing room rather than throwing', () => {
    expect(claimGameStart('gone', undefined, new Set()).ok).toBe(false);
  });

  it('does not let one room block another', () => {
    const starting = new Set<string>();
    expect(claimGameStart('room-a', { status: 'waiting' }, starting).ok).toBe(true);
    expect(claimGameStart('room-b', { status: 'waiting' }, starting).ok).toBe(true);
  });
});

describe('releaseGameStart (R-2)', () => {
  it('frees the room so a retry after failure can start', () => {
    const starting = new Set<string>();
    claimGameStart('room-a', { status: 'waiting' }, starting);
    releaseGameStart('room-a', starting);
    // A failed first attempt (e.g. a short balance) must not lock the room.
    expect(claimGameStart('room-a', { status: 'waiting' }, starting).ok).toBe(true);
  });

  it('is harmless for a room that was never claimed', () => {
    const starting = new Set<string>();
    // `delete` on a missing key is a no-op; assert the set stays empty.
    releaseGameStart('never', starting);
    expect(starting.size).toBe(0);
  });
});

describe('duplicate start cannot deduct twice (R-2)', () => {
  it('only the claiming caller proceeds to deduction', async () => {
    // Mirrors the handler: the claim is taken synchronously, then the handler
    // awaits (DB fetch / deduction) before releasing. Two events arriving in
    // that window is the double-charge scenario. The deferred promise holds the
    // first attempt mid-flight so the second genuinely overlaps it.
    const starting = new Set<string>();
    const entered: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const attempt = async (tag: string, wait: Promise<void> | null) => {
      const claim = claimGameStart('room-a', { status: 'waiting' }, starting);
      if (!claim.ok) return;
      try {
        entered.push(tag);
        if (wait) await wait; // simulates the entry-fee awaits
      } finally {
        releaseGameStart('room-a', starting);
      }
    };

    const first = attempt('first', gate); // claimed, now in flight
    const second = attempt('second', null); // arrives during the await
    releaseFirst();
    await first;
    await second;

    expect(entered).toEqual(['first']);
  });

  it('a failed attempt releases the claim, so the retry charges exactly once', () => {
    const starting = new Set<string>();
    let charges = 0;

    const attempt = (succeeds: boolean) => {
      const claim = claimGameStart('room-a', { status: 'waiting' }, starting);
      if (!claim.ok) return false;
      try {
        if (!succeeds) return false; // e.g. insufficient balance
        charges += 1;
        return true;
      } finally {
        releaseGameStart('room-a', starting);
      }
    };

    expect(attempt(false)).toBe(false); // failed start, nothing charged
    expect(attempt(true)).toBe(true); // retry succeeds
    expect(charges).toBe(1); // charged exactly once
  });
});

// ---------------------------------------------------------------------------
// R-2 — entry-fee planning
// ---------------------------------------------------------------------------

describe('planEntryFees (R-2)', () => {
  const players = [
    { uid: 'p1', name: 'A' },
    { uid: 'p2', name: 'B' },
    { uid: 'bot', name: 'Bot', isBot: true },
  ];

  it('charges every affordable human and skips bots', () => {
    const plan = planEntryFees(players, 100, { p1: 500, p2: 300 });
    expect(plan.allAffordable).toBe(true);
    expect(plan.chargeable.map((c) => c.uid)).toEqual(['p1', 'p2']);
  });

  it('detects a short player before any deduction happens', () => {
    const plan = planEntryFees(players, 100, { p1: 500, p2: 50 });
    expect(plan.allAffordable).toBe(false);
    expect(plan.short.map((s) => s.uid)).toEqual(['p2']);
  });

  it('treats an unreadable balance as short rather than charging blind', () => {
    const plan = planEntryFees(players, 100, { p1: 500 });
    expect(plan.allAffordable).toBe(false);
    expect(plan.short.map((s) => s.uid)).toEqual(['p2']);
  });

  it('is a no-op when the entry fee is zero', () => {
    const plan = planEntryFees(players, 0, {});
    expect(plan.allAffordable).toBe(true);
    expect(plan.chargeable).toEqual([]);
  });

  it('excludes bots even when they have no balance entry', () => {
    const plan = planEntryFees(players, 100, { p1: 500, p2: 500 });
    expect(plan.chargeable.map((c) => c.uid)).not.toContain('bot');
    expect(plan.allAffordable).toBe(true);
  });
});
