import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Phase C — game-ended winner effect payload guards.
 *
 * These are source-level guards because gameLogic.ts imports dbService, which
 * initializes environment-driven database configuration at module load. The
 * assertions pin the exact server-side derivation so the effect cannot be
 * sourced from client input or omitted from the payload.
 */

const source = readFileSync(new URL('../gameLogic.ts', import.meta.url), 'utf8');

// Evaluate the exact resolveWinnerEffect helper without importing gameLogic.ts,
// because that module imports dbService and initializes environment-driven
// database configuration at module load.
const resolveWinnerEffect = (() => {
  const helperSource = source
    .slice(
      source.indexOf('export const resolveWinnerEffect'),
      source.indexOf('export const endGame'),
    )
    .trim();
  const jsHelperSource = helperSource.replace(
    "export const resolveWinnerEffect = (winner: Pick<Player, 'equippedItems'>): string => {",
    'const resolveWinnerEffect = (winner) => {',
  );
  return new Function(
    `${jsHelperSource}\nreturn resolveWinnerEffect;`,
  )() as (winner: { equippedItems?: { effect?: unknown } }) => string;
})();

const ALL_VICTORY_EFFECT_IDS = [
  'effect_confetti',
  'effect_fireworks',
  'effect_cherry_blossom',
  'effect_lightning',
  'effect_golden_shower',
  'effect_dragon_fire',
] as const;

describe('Phase C game-ended winner effect payload', () => {
  it('derives the effect exclusively from the trusted winner object', () => {
    expect(source).toContain('const effect = winner.equippedItems?.effect;');
    expect(source).toContain(
      "return typeof effect === 'string' && effect.length > 0 ? effect : 'default';",
    );
  });

  it('falls back to default for missing, empty, and non-string values', () => {
    const helper = source.slice(
      source.indexOf('export const resolveWinnerEffect'),
      source.indexOf('export const endGame'),
    );
    expect(helper).toContain('winner.equippedItems?.effect');
    expect(helper).toContain("typeof effect === 'string'");
    expect(helper).toContain('effect.length > 0');
    expect(helper).toContain("'default'");
  });

  it('adds effect to the existing winner payload without removing winner fields', () => {
    const payload = source.slice(
      source.indexOf('broadcastToRoom(roomName, "game-ended"'),
      source.indexOf('minDurationMet: room.minDurationMet'),
    );
    expect(payload).toContain('uid: winner.uid');
    expect(payload).toContain('name: winner.name');
    expect(payload).toContain('money: winner.money');
    expect(payload).toContain('properties: winner.inventory.properties?.length || 0');
    expect(payload).toContain('effect: resolveWinnerEffect(winner)');
  });

  it('does not import or consult client payloads for the winner effect', () => {
    const helper = source.slice(
      source.indexOf('export const resolveWinnerEffect'),
      source.indexOf('export const endGame'),
    );
    expect(helper).not.toContain('socket');
    expect(helper).not.toContain('payload');
    expect(helper).not.toContain('request');
    expect(helper).not.toContain('effect_confetti');
    expect(helper).not.toContain('effect_fireworks');
    expect(helper).not.toContain('effect_cherry_blossom');
    expect(helper).not.toContain('effect_lightning');
    expect(helper).not.toContain('effect_golden_shower');
    expect(helper).not.toContain('effect_dragon_fire');
  });

  it('passes all six valid effect IDs through resolveWinnerEffect unchanged', () => {
    for (const effectId of ALL_VICTORY_EFFECT_IDS) {
      expect(
        resolveWinnerEffect({ equippedItems: { effect: effectId } }),
      ).toBe(effectId);
    }
  });

  it('falls back to default for missing, empty, and invalid non-string effects', () => {
    expect(resolveWinnerEffect({})).toBe('default');
    expect(resolveWinnerEffect({ equippedItems: {} })).toBe('default');
    expect(resolveWinnerEffect({ equippedItems: { effect: undefined } })).toBe('default');
    expect(resolveWinnerEffect({ equippedItems: { effect: null } })).toBe('default');
    expect(resolveWinnerEffect({ equippedItems: { effect: '' } })).toBe('default');

    for (const invalid of [0, 123, true, {}, [], ['effect_confetti']]) {
      expect(resolveWinnerEffect({ equippedItems: { effect: invalid } })).toBe('default');
    }
  });

  it('keeps the trusted winner effect ID inside game-ended.winner.effect', () => {
    const payload = source.slice(
      source.indexOf('broadcastToRoom(roomName, "game-ended"'),
      source.indexOf('minDurationMet: room.minDurationMet'),
    );
    const winnerBlockStart = payload.indexOf('winner: {');
    const winnerBlockEnd = payload.indexOf('reason,', winnerBlockStart);
    const winnerBlock = payload.slice(winnerBlockStart, winnerBlockEnd);

    expect(winnerBlockStart).toBeGreaterThan(-1);
    expect(winnerBlock).toContain('uid: winner.uid');
    expect(winnerBlock).toContain('name: winner.name');
    expect(winnerBlock).toContain('effect: resolveWinnerEffect(winner)');
  });
});
