import { describe, it, expect } from 'vitest';
import { resolveCardEffect, chanceEffects, communityEffects, CARD_DECK_SIZE } from '../cardRules.js';
import { makeRoom, makePlayer } from '../../../test/helpers.js';

const draw = (deck: string, cardId: number, players: Parameters<typeof makeRoom>[0], uid: string) => {
  const room = makeRoom(players);
  const result = resolveCardEffect(room, uid, deck, cardId);
  return { room, result };
};

describe('resolveCardEffect - deck and data validation', () => {
  it('returns null when the room is missing', () => {
    expect(resolveCardEffect(undefined, 'a', 'chance', 1)).toBeNull();
  });

  it('returns null when the player is not in the room', () => {
    const room = makeRoom([makePlayer('a')]);
    expect(resolveCardEffect(room, 'ghost', 'chance', 1)).toBeNull();
  });

  it('returns null for an unknown card id', () => {
    const room = makeRoom([makePlayer('a')]);
    expect(resolveCardEffect(room, 'a', 'chance', 0)).toBeNull();
    expect(resolveCardEffect(room, 'a', 'chance', 17)).toBeNull();
    expect(resolveCardEffect(room, 'a', 'chance', -1)).toBeNull();
    expect(resolveCardEffect(room, 'a', 'chance', 99)).toBeNull();
  });

  it('does not mutate state for an unknown card id', () => {
    const player = makePlayer('a', { money: 500, position: 12, inCardDraw: true });
    const room = makeRoom([player]);
    resolveCardEffect(room, 'a', 'community', 42);
    expect(player.money).toBe(500);
    expect(player.position).toBe(12);
    expect(player.inCardDraw).toBe(true);
  });

  it('P-4: an unknown deck type falls back to the community deck', () => {
    const { result } = draw('legendary', 2, [makePlayer('a', { money: 100 })], 'a');
    expect(result?.deck).toBe('community');
    expect(result?.player.money).toBe(300);
  });

  it('defines exactly 16 cards in each deck', () => {
    expect(Object.keys(chanceEffects)).toHaveLength(CARD_DECK_SIZE);
    expect(Object.keys(communityEffects)).toHaveLength(CARD_DECK_SIZE);
  });
});

describe('chance cards - money and movement', () => {
  it('card 1 moves to GO and collects 200', () => {
    const { result } = draw('chance', 1, [makePlayer('a', { money: 100, position: 20 })], 'a');
    expect(result?.player.position).toBe(0);
    expect(result?.player.money).toBe(300);
    expect(result?.events).toEqual([{ event: 'collect-money', payload: { uid: 'a', reason: 'card' } }]);
  });

  it('card 2 moves to 34 and pays pass-GO only when wrapping', () => {
    const wrapping = draw('chance', 2, [makePlayer('a', { money: 100, position: 35 })], 'a');
    expect(wrapping.result?.player.position).toBe(34);
    expect(wrapping.result?.player.money).toBe(300);

    const direct = draw('chance', 2, [makePlayer('a', { money: 100, position: 10 })], 'a');
    expect(direct.result?.player.position).toBe(34);
    expect(direct.result?.player.money).toBe(100);
  });

  it('card 3 moves to 24 and pays pass-GO only when wrapping', () => {
    const wrapping = draw('chance', 3, [makePlayer('a', { money: 100, position: 30 })], 'a');
    expect(wrapping.result?.player.money).toBe(300);
    const direct = draw('chance', 3, [makePlayer('a', { money: 100, position: 5 })], 'a');
    expect(direct.result?.player.position).toBe(24);
    expect(direct.result?.player.money).toBe(100);
  });

  it('card 4 moves to the nearest utility and wraps', () => {
    expect(draw('chance', 4, [makePlayer('a', { position: 3 })], 'a').result?.player.position).toBe(12);
    expect(draw('chance', 4, [makePlayer('a', { position: 12 })], 'a').result?.player.position).toBe(28);
    expect(draw('chance', 4, [makePlayer('a', { position: 30 })], 'a').result?.player.position).toBe(12);
  });

  it('card 5 moves to the nearest railroad and wraps', () => {
    expect(draw('chance', 5, [makePlayer('a', { position: 3 })], 'a').result?.player.position).toBe(5);
    expect(draw('chance', 5, [makePlayer('a', { position: 26 })], 'a').result?.player.position).toBe(35);
    expect(draw('chance', 5, [makePlayer('a', { position: 36 })], 'a').result?.player.position).toBe(5);
  });

  it('card 6 pays 50', () => {
    expect(draw('chance', 6, [makePlayer('a', { money: 100 })], 'a').result?.player.money).toBe(150);
  });

  it('card 7 grants a jail card', () => {
    const { result } = draw('chance', 7, [makePlayer('a')], 'a');
    expect(result?.player.inventory.chanceCards).toEqual([7]);
  });
});
describe('chance card 8 - go back three spaces', () => {
  it('moves back three spaces with wrap-around', () => {
    expect(draw('chance', 8, [makePlayer('a', { position: 10 })], 'a').result?.player.position).toBe(7);
    expect(draw('chance', 8, [makePlayer('a', { position: 1 })], 'a').result?.player.position).toBe(38);
    expect(draw('chance', 8, [makePlayer('a', { position: 0 })], 'a').result?.player.position).toBe(37);
  });

  it('collects 200 when landing on GO', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 3, money: 100 })], 'a');
    expect(result?.player.position).toBe(0);
    expect(result?.player.money).toBe(300);
  });

  it('triggers a community draw when landing on the community square', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 36 })], 'a');
    expect(result?.player.inCardDraw).toBe(true);
    expect(result?.events).toEqual([{ event: 'before-draw', payload: { type: 'community', uid: 'a' } }]);
  });

  it('pays luxury tax of 100 when landing on 38', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 1, money: 500 })], 'a');
    expect(result?.player.money).toBe(400);
    expect(result?.events).toEqual([{ event: 'tax-paid', payload: { uid: 'a', amount: 100 } }]);
  });

  it('pays income tax of 200 when landing on 4', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 7, money: 500 })], 'a');
    expect(result?.player.position).toBe(4);
    expect(result?.player.money).toBe(300);
    expect(result?.events).toEqual([{ event: 'tax-paid', payload: { uid: 'a', amount: 200 } }]);
  });

  it('does nothing extra on an ordinary square', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 20, money: 500 })], 'a');
    expect(result?.player.position).toBe(17);
    expect(result?.player.money).toBe(500);
    expect(result?.events).toEqual([]);
  });
});

describe('chance cards - remaining effects', () => {
  it('card 9 sends the player to jail', () => {
    expect(draw('chance', 9, [makePlayer('a', { position: 20 })], 'a').result?.player.position).toBe(10);
  });

  it('card 10 charges 25, card 11 charges 15', () => {
    expect(draw('chance', 10, [makePlayer('a', { money: 100 })], 'a').result?.player.money).toBe(75);
    expect(draw('chance', 11, [makePlayer('a', { money: 100 })], 'a').result?.player.money).toBe(85);
  });

  it('card 12 moves to the airport and card 13 to Yangon', () => {
    expect(draw('chance', 12, [makePlayer('a')], 'a').result?.player.position).toBe(35);
    expect(draw('chance', 13, [makePlayer('a')], 'a').result?.player.position).toBe(39);
  });

  it('card 14 pays 50 to every other player', () => {
    const players = [makePlayer('a', { money: 500 }), makePlayer('b', { money: 100 }), makePlayer('c', { money: 100 })];
    const room = makeRoom(players);
    resolveCardEffect(room, 'a', 'chance', 14);
    expect(players[0].money).toBe(400);
    expect(players[1].money).toBe(150);
    expect(players[2].money).toBe(150);
  });

  it('P-7: card 14 also pays bankrupt and surrendered players', () => {
    const players = [makePlayer('a', { money: 500 }), makePlayer('b', { money: 0, bankrupt: true })];
    resolveCardEffect(makeRoom(players), 'a', 'chance', 14);
    expect(players[0].money).toBe(450);
    expect(players[1].money).toBe(50);
  });

  it('card 15 pays 150 and card 16 pays 100', () => {
    expect(draw('chance', 15, [makePlayer('a', { money: 100 })], 'a').result?.player.money).toBe(250);
    expect(draw('chance', 16, [makePlayer('a', { money: 100 })], 'a').result?.player.money).toBe(200);
  });
});
describe('community cards - money and movement', () => {
  it('card 1 moves to GO and collects 200', () => {
    const { result } = draw('community', 1, [makePlayer('a', { money: 100, position: 30 })], 'a');
    expect(result?.player.position).toBe(0);
    expect(result?.player.money).toBe(300);
    expect(result?.events).toEqual([{ event: 'collect-money', payload: { uid: 'a', reason: 'card' } }]);
  });

  it('cards 2, 4, 8, 9, 11, 14, 15 and 16 pay the player', () => {
    const expected: Record<number, number> = { 2: 200, 4: 50, 8: 100, 9: 20, 11: 100, 14: 25, 15: 10, 16: 100 };
    for (const [card, amount] of Object.entries(expected)) {
      const { result } = draw('community', Number(card), [makePlayer('a', { money: 0 })], 'a');
      expect(result?.player.money).toBe(amount);
    }
  });

  it('cards 3, 12 and 13 charge the player', () => {
    const expected: Record<number, number> = { 3: 50, 12: 100, 13: 50 };
    for (const [card, amount] of Object.entries(expected)) {
      const { result } = draw('community', Number(card), [makePlayer('a', { money: 500 })], 'a');
      expect(result?.player.money).toBe(500 - amount);
    }
  });

  it('card 5 grants a community chest jail card', () => {
    const { result } = draw('community', 5, [makePlayer('a')], 'a');
    expect(result?.player.inventory.communityChestCards).toEqual([5]);
    expect(result?.player.inventory.chanceCards).toEqual([]);
  });

  it('card 6 sends the player to jail', () => {
    expect(draw('community', 6, [makePlayer('a', { position: 25 })], 'a').result?.player.position).toBe(10);
  });

  it('card 7 collects 50 from every other player', () => {
    const players = [makePlayer('a', { money: 0 }), makePlayer('b', { money: 200 }), makePlayer('c', { money: 200 })];
    resolveCardEffect(makeRoom(players), 'a', 'community', 7);
    expect(players[0].money).toBe(100);
    expect(players[1].money).toBe(150);
    expect(players[2].money).toBe(150);
  });

  it('card 10 collects 10 from every other player', () => {
    const players = [makePlayer('a', { money: 0 }), makePlayer('b', { money: 100 }), makePlayer('c', { money: 100 })];
    resolveCardEffect(makeRoom(players), 'a', 'community', 10);
    expect(players[0].money).toBe(20);
    expect(players[1].money).toBe(90);
    expect(players[2].money).toBe(90);
  });

  it('P-7: card 10 also charges bankrupt players', () => {
    const players = [makePlayer('a', { money: 0 }), makePlayer('b', { money: 5, bankrupt: true })];
    resolveCardEffect(makeRoom(players), 'a', 'community', 10);
    expect(players[0].money).toBe(10);
    expect(players[1].money).toBe(-5);
  });

  it('two-player money transfer is symmetric', () => {
    const players = [makePlayer('a', { money: 100 }), makePlayer('b', { money: 100 })];
    resolveCardEffect(makeRoom(players), 'b', 'community', 7);
    expect(players[0].money).toBe(50);
    expect(players[1].money).toBe(150);
  });
});

describe('resolveCardEffect - shared state handling', () => {
  it('clears inCardDraw before the effect runs', () => {
    const player = makePlayer('a', { inCardDraw: true });
    resolveCardEffect(makeRoom([player]), 'a', 'chance', 6);
    expect(player.inCardDraw).toBe(false);
  });

  it('lets chance card 8 set inCardDraw again after the reset', () => {
    const player = makePlayer('a', { position: 36, inCardDraw: true });
    resolveCardEffect(makeRoom([player]), 'a', 'chance', 8);
    expect(player.inCardDraw).toBe(true);
  });

  it('reports the position before the effect', () => {
    const { result } = draw('chance', 12, [makePlayer('a', { position: 3 })], 'a');
    expect(result?.oldPosition).toBe(3);
    expect(result?.player.position).toBe(35);
  });

  it('records events in the order the effect emits them', () => {
    const { result } = draw('chance', 8, [makePlayer('a', { position: 3 })], 'a');
    expect(result?.events.map(e => e.event)).toEqual(['collect-money']);
  });

  it('leaves other players untouched for single-player effects', () => {
    const players = [makePlayer('a', { money: 100 }), makePlayer('b', { money: 100 })];
    resolveCardEffect(makeRoom(players), 'a', 'chance', 15);
    expect(players[0].money).toBe(250); // 100 + 150 from card 15
    expect(players[1].money).toBe(100);
  });
});