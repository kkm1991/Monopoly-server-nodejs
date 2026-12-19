import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildTrustedEquippedItems,
  resolveCosmeticsUpdate,
} from '../cosmeticsUpdate.js';
import { authorizePlayerAction } from '../socketIdentity.js';

/**
 * Effect persistence regressions.
 *
 * The resolver and hydration helper are executed directly (runtime tests with
 * mocked economy data). The server socket handlers themselves cannot be
 * imported in this zero-dependency harness, so the create/join/reconnect wiring
 * assertions at the end are explicitly source-level guards.
 */

const serverSource = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');

const makePlayers = (effect = 'default', legacyAvatar?: string) => [
  {
    uid: 'u1',
    name: 'Alice',
    equippedItems: {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: legacyAvatar ?? 'avatar_king',
      effect,
    },
  },
  {
    uid: 'u2',
    name: 'Bob',
    equippedItems: {
      dice_skin: 'default',
      board_theme: 'default',
      avatar: 'default',
      effect: 'default',
    },
  },
];

describe('effect equip persistence — runtime resolver/hydration', () => {
  it('Dragon Breath persists through trusted economy hydration', () => {
    const hydrated = buildTrustedEquippedItems({
      coins: 10,
      gems: 2,
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_dragon_fire',
    });

    expect(hydrated).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_dragon_fire',
    });
  });

  it('leave then join/create another room keeps Thunder Strike in equippedItems.effect', () => {
    const economy = {
      dice_skin: 'default',
      board_theme: 'default',
      avatar: 'default',
      effect: 'effect_lightning',
    };

    // Leaving removes the room player; a fresh room/join hydrates from economy.
    const joinedRoomPlayer = { uid: 'u1', equippedItems: buildTrustedEquippedItems(economy) };
    const createdRoomPlayer = { uid: 'u1', equippedItems: buildTrustedEquippedItems(economy) };

    expect(joinedRoomPlayer.equippedItems.effect).toBe('effect_lightning');
    expect(createdRoomPlayer.equippedItems.effect).toBe('effect_lightning');
  });

  it('disconnect/reconnect keeps Golden Rain in equippedItems.effect', () => {
    const economy = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_golden_shower',
    };
    const reconnected = { equippedItems: buildTrustedEquippedItems(economy) };
    expect(reconnected.equippedItems.effect).toBe('effect_golden_shower');
  });

  it('unequipped effect joins as default without touching other slots', () => {
    const hydrated = buildTrustedEquippedItems({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'default',
    });

    expect(hydrated.effect).toBe('default');
    expect(hydrated.dice_skin).toBe('dice_gold');
    expect(hydrated.board_theme).toBe('theme_dark');
    expect(hydrated.avatar).toBe('avatar_king');
  });

  it('equipping an effect leaves avatar, board theme, and dice skin unchanged', async () => {
    const players = makePlayers('default');
    const economy = {
      ownedItems: ['dice_gold', 'theme_dark', 'avatar_king', 'effect_dragon_fire'],
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'default',
    };

    const outcome = await resolveCosmeticsUpdate({
      auth: authorizePlayerAction('u1', players, 'u1'),
      players,
      equippedItems: { effect: 'effect_dragon_fire' },
      fetchPlayerEconomy: async () => economy,
    });

    expect(outcome.ok).toBe(true);
    expect(players[0].equippedItems).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_dragon_fire',
    });
  });

  it('an incomplete payload cannot erase the server effect', async () => {
    const players = makePlayers('effect_golden_shower');
    const economy = {
      ownedItems: ['dice_gold', 'theme_dark', 'avatar_king', 'effect_golden_shower'],
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_golden_shower',
    };

    const outcome = await resolveCosmeticsUpdate({
      auth: authorizePlayerAction('u1', players, 'u1'),
      players,
      equippedItems: { avatar: 'avatar_king' },
      fetchPlayerEconomy: async () => economy,
    });

    expect(outcome.ok).toBe(true);
    expect(players[0].equippedItems?.effect).toBe('effect_golden_shower');
  });

  it('a legacy unowned unchanged slot no longer blocks an effect equip full payload', async () => {
    const players = makePlayers('default', 'avatar_legacy_grant');
    const economy = {
      ownedItems: ['effect_lightning'],
      dice_skin: 'default',
      board_theme: 'default',
      avatar: 'avatar_legacy_grant',
      effect: 'default',
    };

    const outcome = await resolveCosmeticsUpdate({
      auth: authorizePlayerAction('u1', players, 'u1'),
      players,
      equippedItems: {
        dice_skin: 'default',
        board_theme: 'default',
        avatar: 'avatar_legacy_grant',
        effect: 'effect_lightning',
      },
      fetchPlayerEconomy: async () => economy,
    });

    expect(outcome.ok).toBe(true);
    expect(players[0].equippedItems?.effect).toBe('effect_lightning');
    expect(players[0].equippedItems?.avatar).toBe('avatar_legacy_grant');
  });

  it('forged identity and unowned effect ids are rejected without mutation', async () => {
    const forgedPlayers = makePlayers('default');
    const forgedAuth = authorizePlayerAction('u1', forgedPlayers, 'u2');
    const forged = await resolveCosmeticsUpdate({
      auth: forgedAuth,
      players: forgedPlayers,
      equippedItems: { effect: 'effect_lightning' },
      fetchPlayerEconomy: async () => ({ ownedItems: ['effect_lightning'] }),
    });
    expect(forged.ok).toBe(false);
    expect(forged.reason).toBe('forbidden');
    expect(forgedPlayers[0].equippedItems?.effect).toBe('default');

    const unownedPlayers = makePlayers('default');
    const unowned = await resolveCosmeticsUpdate({
      auth: authorizePlayerAction('u1', unownedPlayers, 'u1'),
      players: unownedPlayers,
      equippedItems: { effect: 'effect_dragon_fire' },
      fetchPlayerEconomy: async () => ({
        ownedItems: ['avatar_king'],
        dice_skin: 'default',
        board_theme: 'default',
        avatar: 'avatar_king',
        effect: 'default',
      }),
    });
    expect(unowned.ok).toBe(false);
    expect(unowned.reason).toBe('invalid');
    expect(unownedPlayers[0].equippedItems?.effect).toBe('default');
  });
});

describe('effect hydration wiring — source-level guards (server.ts not importable in harness)', () => {
  it('uses the complete four-slot helper for create, join, and reconnect', () => {
    expect(serverSource).toContain(
      "import { buildTrustedEquippedItems, resolveCosmeticsUpdate } from './src/security/cosmeticsUpdate.js';",
    );
    expect(serverSource.split('buildTrustedEquippedItems(economyAndCosmetics)').length - 1).toBe(3);
    expect(serverSource).toContain('equippedItems: buildTrustedEquippedItems(economyAndCosmetics)');
    expect(serverSource).toContain(
      'existingPlayer.equippedItems = buildTrustedEquippedItems(economyAndCosmetics);',
    );
    expect(serverSource).not.toContain('effect: economyAndCosmetics.effect || "default"');
  });

  it('uses the shared helper so no hydration path can drop the effect slot', () => {
    const helperSource = readFileSync(
      new URL('../cosmeticsUpdate.ts', import.meta.url),
      'utf8',
    );
    expect(helperSource).toContain('export function buildTrustedEquippedItems');
    expect(helperSource).toContain('effect: economyAndCosmetics.effect || DEFAULT_COSMETIC');
  });
});
