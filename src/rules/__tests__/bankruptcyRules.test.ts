import { describe, it, expect } from 'vitest';
import { settleBankruptcy, findNextTurnIndex } from '../bankruptcyRules.js';

describe('settleBankruptcy (H-04)', () => {
  it('pays what the player holds and reports the rest of the debt', () => {
    expect(settleBankruptcy(300, 1000)).toEqual({ paidAmount: 300, remainingDebt: 700 });
  });

  it('clamps the reported debt at zero when the player holds more than they owe', () => {
    // Before H-04 the duplicate handlers emitted `debtAmount - amountPaid`, which is
    // negative here; the client renders it as a negative debt.
    expect(settleBankruptcy(500, 200)).toEqual({ paidAmount: 500, remainingDebt: 0 });
  });

  it('handles exact payment and an empty wallet', () => {
    expect(settleBankruptcy(200, 200)).toEqual({ paidAmount: 200, remainingDebt: 0 });
    expect(settleBankruptcy(0, 750)).toEqual({ paidAmount: 0, remainingDebt: 750 });
  });

  it('handles a missing or non-numeric debt without producing NaN', () => {
    expect(settleBankruptcy(150, undefined)).toEqual({ paidAmount: 150, remainingDebt: 0 });
    expect(settleBankruptcy(150, NaN)).toEqual({ paidAmount: 150, remainingDebt: 0 });
    expect(settleBankruptcy(undefined, 400)).toEqual({ paidAmount: 0, remainingDebt: 400 });
  });
});

describe('findNextTurnIndex (H-04)', () => {
  const p = (overrides: any = {}) => ({ surrendered: false, bankrupt: false, disconnected: false, ...overrides });

  it('advances to the next active player', () => {
    expect(findNextTurnIndex([p(), p(), p()], 0)).toBe(1);
    expect(findNextTurnIndex([p(), p(), p()], 1)).toBe(2);
  });

  it('wraps around to the first eligible player', () => {
    expect(findNextTurnIndex([p(), p(), p()], 2)).toBe(0);
  });

  it('skips bankrupt, surrendered and disconnected players', () => {
    expect(findNextTurnIndex([p(), p({ bankrupt: true }), p(), p({ surrendered: true })], 0)).toBe(2);
    expect(findNextTurnIndex([p(), p({ disconnected: true }), p()], 0)).toBe(2);
  });

  it('returns null when nobody is eligible', () => {
    expect(findNextTurnIndex([p({ bankrupt: true }), p({ surrendered: true })], 0)).toBeNull();
    expect(findNextTurnIndex([], 0)).toBeNull();
  });

  it('tolerates a bad starting index', () => {
    expect(findNextTurnIndex([p(), p()], -1)).toBe(1);
    expect(findNextTurnIndex([p(), p()], 99)).toBe(0);
  });
});