import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildTrustedEquippedItems,
  refreshPlayersCosmeticsBeforeStart,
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
      "import { buildTrustedEquippedItems, refreshPlayersCosmeticsBeforeStart, resolveCosmeticsUpdate } from './src/security/cosmeticsUpdate.js';",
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

describe('start-game cosmetic refresh — runtime helper tests (mocked economy)', () => {
  it('refreshes an existing room player effect before start-game', async () => {
    const players = [
      {
        uid: 'host',
        name: 'Host',
        money: 1500,
        isActive: true,
        equippedItems: {
          dice_skin: 'default',
          board_theme: 'default',
          avatar: 'default',
          effect: 'default',
        },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => ({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_cherry_blossom',
    }));

    expect(refreshed[0].equippedItems).toEqual({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_cherry_blossom',
    });
  });

  it('preserves all unrelated player fields while merging fresh cosmetics', async () => {
    const players = [
      {
        uid: 'host',
        name: 'Host',
        money: 1750,
        position: 7,
        properties: [3, 5],
        socketId: 'socket-host',
        disconnected: false,
        surrendered: false,
        isBot: false,
        inventory: { properties: [3, 5], chanceCards: [], communityChestCards: [] },
        equippedItems: {
          dice_skin: 'default',
          board_theme: 'default',
          avatar: 'default',
          effect: 'default',
        },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => ({
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_fireworks',
    }));

    expect(refreshed[0].uid).toBe('host');
    expect(refreshed[0].name).toBe('Host');
    expect(refreshed[0].money).toBe(1750);
    expect(refreshed[0].position).toBe(7);
    expect(refreshed[0].properties).toEqual([3, 5]);
    expect(refreshed[0].socketId).toBe('socket-host');
    expect(refreshed[0].disconnected).toBe(false);
    expect(refreshed[0].surrendered).toBe(false);
    expect(refreshed[0].isBot).toBe(false);
    expect(refreshed[0].inventory).toEqual({
      properties: [3, 5],
      chanceCards: [],
      communityChestCards: [],
    });
    expect(refreshed[0].equippedItems?.effect).toBe('effect_fireworks');
  });

  it('keeps valid existing cosmetics when economy fetch fails', async () => {
    const existingEquipped = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    };
    const players = [
      {
        uid: 'host',
        name: 'Host',
        equippedItems: { ...existingEquipped },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => {
      throw new Error('economy API down');
    });

    expect(refreshed[0].equippedItems).toEqual(existingEquipped);
  });

  it('does not erase cosmetics on an empty or invalid economy response', async () => {
    const existingEquipped = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    };
    const players = [
      {
        uid: 'host',
        name: 'Host',
        equippedItems: { ...existingEquipped },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => ({}));

    expect(refreshed[0].equippedItems).toEqual(existingEquipped);
  });

  it('does not erase existing cosmetics from an incomplete legacy response', async () => {
    const existingEquipped = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    };
    const players = [
      {
        uid: 'host',
        name: 'Host',
        equippedItems: { ...existingEquipped },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => ({
      dice_skin: 'default',
      board_theme: 'default',
      avatar: 'default',
    }));

    expect(refreshed[0].equippedItems).toEqual(existingEquipped);
  });

  it('does not erase cosmetics when the safe economy lookup returns null', async () => {
    const existingEquipped = {
      dice_skin: 'dice_gold',
      board_theme: 'theme_dark',
      avatar: 'avatar_king',
      effect: 'effect_confetti',
    };
    const players = [
      {
        uid: 'host',
        name: 'Host',
        equippedItems: { ...existingEquipped },
      },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async () => null);

    expect(refreshed[0].equippedItems).toEqual(existingEquipped);
  });

  it('does not fetch or modify bots', async () => {
    const bot = {
      uid: 'bot_1',
      name: 'Bot',
      isBot: true,
      equippedItems: {
        dice_skin: 'bot_skin',
        board_theme: 'bot_theme',
        avatar: 'bot_avatar',
        effect: 'bot_effect',
      },
    };
    let fetches = 0;

    const refreshed = await refreshPlayersCosmeticsBeforeStart([bot], async () => {
      fetches += 1;
      return { effect: 'effect_confetti' };
    });

    expect(fetches).toBe(0);
    expect(refreshed[0]).toBe(bot);
    expect(refreshed[0].equippedItems?.effect).toBe('bot_effect');
  });

  it('keeps a newer in-room cosmetic update made while the lookup is in flight', async () => {
    const player = {
      uid: 'host',
      name: 'Host',
      equippedItems: { effect: 'default' },
    };
    let resolveLookup!: (value: any) => void;
    const lookup = new Promise((resolve) => {
      resolveLookup = resolve;
    });

    const refreshPromise = refreshPlayersCosmeticsBeforeStart([player], async () => lookup);
    player.equippedItems = { effect: 'effect_fireworks' };
    resolveLookup({
      dice_skin: 'default',
      board_theme: 'default',
      avatar: 'default',
      effect: 'effect_confetti',
    });
    await refreshPromise;

    expect(player.equippedItems?.effect).toBe('effect_fireworks');
  });

  it('fetches each human player by their own uid', async () => {
    const players = [
      { uid: 'alice', name: 'Alice', isBot: false, equippedItems: { effect: 'default' } },
      { uid: 'bob', name: 'Bob', isBot: false, equippedItems: { effect: 'default' } },
    ];
    const seen: string[] = [];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async (uid) => {
      seen.push(uid);
      return uid === 'alice'
        ? {
            dice_skin: 'default',
            board_theme: 'default',
            avatar: 'default',
            effect: 'effect_confetti',
          }
        : {
            dice_skin: 'default',
            board_theme: 'default',
            avatar: 'default',
            effect: 'effect_fireworks',
          };
    });

    expect(seen).toContain('alice');
    expect(seen).toContain('bob');
    expect(refreshed[0].equippedItems?.effect).toBe('effect_confetti');
    expect(refreshed[1].equippedItems?.effect).toBe('effect_fireworks');
  });

  it('carries the freshly equipped effect into the actual winner payload resolver', async () => {
    const players = [
      { uid: 'alice', name: 'Alice', isBot: false, equippedItems: { effect: 'default' } },
      { uid: 'bob', name: 'Bob', isBot: false, equippedItems: { effect: 'default' } },
    ];

    const refreshed = await refreshPlayersCosmeticsBeforeStart(players, async (uid) =>
      uid === 'alice'
        ? {
            dice_skin: 'dice_gold',
            board_theme: 'theme_dark',
            avatar: 'avatar_king',
            effect: 'effect_cherry_blossom',
          }
        : {
            dice_skin: 'default',
            board_theme: 'default',
            avatar: 'default',
            effect: 'effect_fireworks',
          },
    );
    const actualWinner = refreshed.find((player) => player.uid === 'alice') as any;
    const gameLogicSource = readFileSync(
      new URL('../../services/gameLogic.ts', import.meta.url),
      'utf8',
    );
    const resolveWinnerEffectSource = gameLogicSource.slice(
      gameLogicSource.indexOf('export const resolveWinnerEffect'),
      gameLogicSource.indexOf('export const endGame'),
    );

    expect(actualWinner?.uid).toBe('alice');
    expect(actualWinner?.equippedItems?.effect).toBe('effect_cherry_blossom');
    expect(resolveWinnerEffectSource).toContain('winner.equippedItems?.effect');
    expect(gameLogicSource).toContain('effect: resolveWinnerEffect(winner)');
  });
});

describe('start-game cosmetic refresh — server wiring (source-level guard)', () => {
  it('refreshes room players before marking the game in-game within the claimed handler', () => {
    const startIndex = serverSource.indexOf('socket.on("start-game"');
    const nextIndex = serverSource.indexOf('// ================= Player Move', startIndex);
    const handler = serverSource.slice(startIndex, nextIndex);
    expect(handler).toContain('claimGameStart(roomName, room, startingGames)');
    expect(handler).toContain('await refreshPlayersCosmeticsBeforeStart(');
    expect(handler).toContain('fetchPlayerEconomyOrNull');
    expect(handler).toContain('room.players,\n      fetchPlayerEconomyOrNull,');
    expect(handler.indexOf('await refreshPlayersCosmeticsBeforeStart(')).toBeLessThan(
      handler.indexOf('room.status = "in-game";'),
    );
  });
});
