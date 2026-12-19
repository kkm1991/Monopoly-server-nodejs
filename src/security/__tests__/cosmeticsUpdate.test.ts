import { describe, it, expect } from 'vitest';
import { resolveCosmeticsUpdate } from '../cosmeticsUpdate.js';
import { authorizePlayerAction } from '../socketIdentity.js';

/**
 * Runtime tests for the extracted `update-cosmetics` decision logic.
 *
 * These execute the real resolver + sanitizer + identity helper with mocked
 * economy responses. They do not open sockets or touch a database.
 */

const DEFAULTS = {
  dice_skin: 'default',
  board_theme: 'default',
  avatar: 'default',
  effect: 'default',
};

const makePlayers = () => [
  { uid: 'u1', name: 'Alice', equippedItems: { ...DEFAULTS } },
  { uid: 'u2', name: 'Bob', equippedItems: { ...DEFAULTS } },
];

const makeEconomy = (ownedItems: string[], overrides: Record<string, unknown> = {}) => ({
  ownedItems,
  dice_skin: 'default',
  board_theme: 'default',
  avatar: 'default',
  effect: 'default',
  ...overrides,
});

const authFor = (
  socketUid: string | undefined,
  players: ReturnType<typeof makePlayers>,
  claimedUid?: unknown,
) => authorizePlayerAction(socketUid, players, claimedUid);

describe('resolveCosmeticsUpdate — accepted updates', () => {
  it('accepts a valid owned effect and mutates the player', async () => {
    const players = makePlayers();
    let fetchCalls = 0;

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => {
        fetchCalls += 1;
        return makeEconomy(['effect_confetti']);
      },
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.updated).toBe(true);
    expect(outcome.reason).toBe('updated');
    expect(players[0].equippedItems?.effect).toBe('effect_confetti');
    expect(fetchCalls).toBe(1);
  });

  it('preserves omitted slots on a partial payload', async () => {
    const players = makePlayers();
    const economy = makeEconomy(
      ['dice_gold', 'theme_dark', 'avatar_king', 'effect_confetti'],
      {
        dice_skin: 'dice_gold',
        board_theme: 'theme_dark',
        avatar: 'avatar_king',
        effect: 'default',
      },
    );

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => economy,
    });

    expect(outcome.ok).toBe(true);
    expect(players[0].equippedItems).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    });
  });

  it('refreshes from the trusted economy when no payload is supplied', async () => {
    const players = makePlayers();
    const economy = makeEconomy([], {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    });

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: undefined,
      fetchPlayerEconomy: async () => economy,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.updated).toBe(false);
    expect(outcome.reason).toBe('refreshed');
    expect(players[0].equippedItems).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    });
  });

  const existingSlots = [
    { key: 'dice_skin', value: 'dice_gold' },
    { key: 'board_theme', value: 'theme_dark' },
    { key: 'avatar', value: 'avatar_king' },
  ];

  for (const slot of existingSlots) {
    it(`continues to accept an owned ${slot.key} update`, async () => {
      const players = makePlayers();
      const payload: Record<string, string> = {};
      payload[slot.key] = slot.value;

      const outcome = await resolveCosmeticsUpdate({
        auth: authFor('u1', players, 'u1'),
        players,
        equippedItems: payload,
        fetchPlayerEconomy: async () => makeEconomy([slot.value]),
      });

      expect(outcome.ok).toBe(true);
      expect((players[0].equippedItems as any)?.[slot.key]).toBe(slot.value);
      expect(players[0].equippedItems?.effect).toBe('default');
    });
  }
});

describe('resolveCosmeticsUpdate — rejected payloads do not mutate the room', () => {
  it('rejects an unowned effect', async () => {
    const players = makePlayers();

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => makeEconomy(['avatar_king']),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('invalid');
    expect(players[0].equippedItems?.effect).toBe('default');
  });

  it('rejects an item from the wrong category even when it is owned', async () => {
    const players = makePlayers();

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'avatar_king' },
      fetchPlayerEconomy: async () => makeEconomy(['avatar_king']),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('invalid');
    expect(players[0].equippedItems?.effect).toBe('default');
  });

  it('rejects a payload containing unknown keys', async () => {
    const players = makePlayers();

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti', wallet: 'hacked' },
      fetchPlayerEconomy: async () => makeEconomy(['effect_confetti']),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('invalid');
    expect(players[0].equippedItems?.effect).toBe('default');
  });

  it('rejects malformed payloads', async () => {
    const malformed = ['not-an-object', [], 42, { effect: 123 }];

    for (const payload of malformed) {
      const players = makePlayers();
      const outcome = await resolveCosmeticsUpdate({
        auth: authFor('u1', players, 'u1'),
        players,
        equippedItems: payload,
        fetchPlayerEconomy: async () => makeEconomy(['effect_confetti']),
      });

      expect(outcome.ok).toBe(false);
      expect(outcome.reason).toBe('invalid');
      expect(players[0].equippedItems?.effect).toBe('default');
    }
  });

  it('does not mutate room state when identity is forbidden', async () => {
    const players = makePlayers();
    let fetchCalls = 0;

    // u1 tries to claim u2's player.
    const auth = authFor('u1', players, 'u2');
    const outcome = await resolveCosmeticsUpdate({
      auth,
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => {
        fetchCalls += 1;
        return makeEconomy(['effect_confetti']);
      },
    });

    expect(auth.ok).toBe(false);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('forbidden');
    expect(fetchCalls).toBe(0);
    expect(players[0].equippedItems).toEqual(DEFAULTS);
    expect(players[1].equippedItems).toEqual(DEFAULTS);
  });

  it('does not mutate room state when the socket user has no player in the room', async () => {
    const players = makePlayers();
    let fetchCalls = 0;

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('ghost', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => {
        fetchCalls += 1;
        return makeEconomy(['effect_confetti']);
      },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('forbidden');
    expect(fetchCalls).toBe(0);
    expect(players[0].equippedItems).toEqual(DEFAULTS);
  });

  it('fails closed without mutating when fetchPlayerEconomy rejects', async () => {
    const players = makePlayers();

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => {
        throw new Error('economy API down');
      },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('economy-unavailable');
    expect(players[0].equippedItems).toEqual(DEFAULTS);
  });

  it('fails closed without mutating when the economy response lacks ownedItems (older frontend)', async () => {
    const players = makePlayers();

    const outcome = await resolveCosmeticsUpdate({
      auth: authFor('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_confetti' },
      fetchPlayerEconomy: async () => ({
        // Older frontend response: no ownedItems field at all.
        dice_skin: 'dice_gold',
        board_theme: 'theme_dark',
        avatar: 'avatar_king',
        effect: 'effect_confetti',
      }),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('economy-unavailable');
    expect(players[0].equippedItems).toEqual(DEFAULTS);
  });
});
