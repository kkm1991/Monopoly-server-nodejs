/**
 * Shared logic for `declare-bankruptcy` (audit finding H-04).
 *
 * Two registrations existed. `socket.io` keeps both listeners, so every emit ran
 * both bodies: the player was eliminated twice, paid twice, and
 * `assets-returned-to-bank` fired twice. The second (newer, H-04-complete) body runs
 * now, and the shared decision logic lives here so it can be unit tested without a
 * socket server.
 */

export interface BankruptcySettlement {
  /** Cash taken from the bankrupt player. */
  paidAmount: number;
  /** What the receiver is still owed (never negative). */
  remainingDebt: number;
}

/**
 * The original handler reported `debtAmount - amountPaid` verbatim, so a player who
 * held more cash than they owed was shown a *negative* debt. Clamping at zero is
 * the only behavioural change in H-04; the money movement itself is unchanged
 * (all remaining cash goes to the receiver, as before).
 */
export function settleBankruptcy(cashOnHand: unknown, debtAmount: unknown): BankruptcySettlement {
  const cash = typeof cashOnHand === "number" && Number.isFinite(cashOnHand) ? cashOnHand : 0;
  const debt = typeof debtAmount === "number" && Number.isFinite(debtAmount) ? debtAmount : 0;
  return { paidAmount: cash, remainingDebt: Math.max(0, debt - cash) };
}

export interface TurnCandidate {
  surrendered?: boolean;
  bankrupt?: boolean;
  disconnected?: boolean;
}

/**
 * Next active player after `fromIndex`, skipping surrendered, bankrupt and
 * disconnected players. Mirrors the loop that already existed in the surviving
 * handler (the older duplicate also skipped disconnected players).
 *
 * Returns `null` when nobody is eligible; the caller must then not emit `next-turn`.
 * The original code would have dereferenced `room.players[0]` regardless - this is
 * a guard against an out-of-bounds read, not a rules change, and it cannot trigger
 * while a winner exists because `checkWinCondition` ends the game first.
 */
export function findNextTurnIndex<T extends TurnCandidate>(players: T[], fromIndex: number): number | null {
  if (!Array.isArray(players) || players.length === 0) return null;
  const start = Number.isInteger(fromIndex) && fromIndex >= 0 ? fromIndex : 0;

  for (let step = 1; step <= players.length; step++) {
    const index = (start + step) % players.length;
    const candidate = players[index];
    if (!candidate) continue;
    if (candidate.surrendered || candidate.bankrupt || candidate.disconnected) continue;
    return index;
  }
  return null;
}