import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  sanitizeEquippedItems,
  isValidCosmeticValue,
  COSMETIC_SLOTS,
  DEFAULT_COSMETIC,
} from '../cosmeticSanitizer.js';

const DEFAULTS = {
  dice_skin: DEFAULT_COSMETIC,
  board_theme: DEFAULT_COSMETIC,
  avatar: DEFAULT_COSMETIC,
  effect: DEFAULT_COSMETIC,
};

describe('isValidCosmeticValue — shape and category', () => {
  it('accepts the default sentinel for every slot', () => {
    for (const slot of COSMETIC_SLOTS) {
      expect(isValidCosmeticValue(slot, 'default')).toBe(true);
    }
  });

  it('accepts a correctly-prefixed id for its own slot', () => {
    expect(isValidCosmeticValue('dice_skin', 'dice_gold')).toBe(true);
    expect(isValidCosmeticValue('board_theme', 'theme_dark')).toBe(true);
    expect(isValidCosmeticValue('avatar', 'avatar_king')).toBe(true);
    expect(isValidCosmeticValue('effect', 'effect_confetti')).toBe(true);
  });

  it('rejects an id from the wrong category', () => {
    expect(isValidCosmeticValue('dice_skin', 'avatar_king')).toBe(false);
    expect(isValidCosmeticValue('board_theme', 'dice_gold')).toBe(false);
    expect(isValidCosmeticValue('effect', 'avatar_king')).toBe(false);
    expect(isValidCosmeticValue('effect', 'theme_dark')).toBe(false);
  });

  it('rejects non-strings and empty values', () => {
    expect(isValidCosmeticValue('effect', 123)).toBe(false);
    expect(isValidCosmeticValue('effect', null)).toBe(false);
    expect(isValidCosmeticValue('effect', '')).toBe(false);
    expect(isValidCosmeticValue('effect', {})).toBe(false);
  });

  it('rejects ids with whitespace or unsafe characters', () => {
    expect(isValidCosmeticValue('effect', 'effect_confetti ')).toBe(false);
    expect(isValidCosmeticValue('effect', 'effect_"; DROP TABLE')).toBe(false);
    expect(isValidCosmeticValue('effect', 'effect_confetti\n')).toBe(false);
  });

  it('rejects disproportionately long ids', () => {
    expect(isValidCosmeticValue('effect', 'effect_' + 'a'.repeat(120))).toBe(false);
  });
});

describe('sanitizeEquippedItems — payload validation', () => {
  it('accepts a valid full payload', async () => {
    const res = await sanitizeEquippedItems(
      { dice_skin: 'dice_gold', board_theme: 'theme_dark', avatar: 'avatar_king', effect: 'effect_confetti' },
      DEFAULTS,
    );
    expect(res.ok).toBe(true);
    expect(res.value?.effect).toBe('effect_confetti');
    expect(res.value?.avatar).toBe('avatar_king');
  });

  it('keeps the current value for a slot the client omitted', async () => {
    const current = { ...DEFAULTS, effect: 'effect_fireworks' };
    const res = await sanitizeEquippedItems({ avatar: 'avatar_king' }, current);
    expect(res.ok).toBe(true);
    expect(res.value?.effect).toBe('effect_fireworks');
    expect(res.value?.avatar).toBe('avatar_king');
  });

  it('rejects the whole payload when an unknown slot is present', async () => {
    const res = await sanitizeEquippedItems({ avatar: 'avatar_king', wallet: 'hacked' }, DEFAULTS);
    expect(res.ok).toBe(false);
    expect(res.value).toBeUndefined();
  });

  it('rejects a value that does not match the slot category', async () => {
    const res = await sanitizeEquippedItems({ board_theme: 'dice_gold' }, DEFAULTS);
    expect(res.ok).toBe(false);
  });

  it('rejects a non-object payload', async () => {
    expect((await sanitizeEquippedItems('nope', DEFAULTS)).ok).toBe(false);
    expect((await sanitizeEquippedItems(null, DEFAULTS)).ok).toBe(false);
    expect((await sanitizeEquippedItems([], DEFAULTS)).ok).toBe(false);
  });

  it('allows resetting the effect slot to default', async () => {
    const current = { ...DEFAULTS, effect: 'effect_confetti' };
    const res = await sanitizeEquippedItems({ effect: 'default' }, current);
    expect(res.ok).toBe(true);
    expect(res.value?.effect).toBe('default');
  });

  it('leaves the other slots untouched when only effect changes', async () => {
    const current = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'default',
    };
    const res = await sanitizeEquippedItems({ effect: 'effect_confetti' }, current);
    expect(res.ok).toBe(true);
    expect(res.value).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    });
  });
});

describe('sanitizeEquippedItems — ownership hook', () => {
  it('rejects a value the ownership gate refuses', async () => {
    const res = await sanitizeEquippedItems(
      { effect: 'effect_confetti' },
      DEFAULTS,
      { validate: () => false },
    );
    expect(res.ok).toBe(false);
  });

  it('accepts a value the ownership gate allows', async () => {
    const res = await sanitizeEquippedItems(
      { effect: 'effect_confetti' },
      DEFAULTS,
      { validate: (slot, value) => slot === 'effect' && value === 'effect_confetti' },
    );
    expect(res.ok).toBe(true);
    expect(res.value?.effect).toBe('effect_confetti');
  });

  it('does not call the gate for the default sentinel', async () => {
    let called = false;
    const res = await sanitizeEquippedItems(
      { effect: 'default' },
      DEFAULTS,
      {
        validate: () => {
          called = true;
          return true;
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(called).toBe(false);
  });
});

/**
 * The handler itself: this is the security regression this Phase exists to
 * close. Previously it did `player.equippedItems = equippedItems`.
 */
const serverSource = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');
const handlerModuleSource = readFileSync(
  new URL('../cosmeticsUpdate.ts', import.meta.url),
  'utf8',
);

const updateCosmeticsBody = (): string => {
  const start = serverSource.search(/socket\s*\.on\(\s*["']update-cosmetics["']/);
  if (start < 0) return '';
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/socket\s*\.on\(/);
  const handlerSlice = next < 0 ? rest : rest.slice(0, next);
  // The decision logic lives in the extracted module; include it so these
  // source-level guards still follow the real handler path.
  return handlerSlice + '\n' + handlerModuleSource;
};

describe('update-cosmetics handler (server.ts)', () => {
  it('does not assign the client object wholesale', () => {
    const body = updateCosmeticsBody();
    expect(body.length).toBeGreaterThan(0);
    expect(body).not.toContain('player.equippedItems = equippedItems');
  });

  it('sanitizes the client payload before adopting it', () => {
    const body = updateCosmeticsBody();
    expect(body).toContain('sanitizeEquippedItems');
  });

  it('still enforces identity through authorizePlayerAction', () => {
    const body = updateCosmeticsBody();
    expect(body).toContain('authorizePlayerAction(socket.data.uid');
  });

  it('carries effect through the background-fetch fallback', () => {
    const body = updateCosmeticsBody();
    expect(body).toContain('effect: economyAndCosmetics.effect');
  });

  it('takes the persisted economy as the source of truth', () => {
    const body = updateCosmeticsBody();
    expect(body).toContain('fetchPlayerEconomy(uid)');
    expect(body).toContain('const trusted');
  });

  it('checks ownership against ownedItems, not against the payload', () => {
    const body = updateCosmeticsBody();
    expect(body).toContain('ownedItems');
    expect(body).toContain('validate: (_slot, value) => owned.has(value)');
  });

  it('never equips an unowned id', () => {
    const body = updateCosmeticsBody();
    // The ownership set must be built from the trusted economy response, not
    // from anything in the client payload.
    expect(body).toContain('economyAndCosmetics.ownedItems');
  });
});
