import type { Room, Player } from '../types/index.js';
import { nearestCell, nearestUtility } from './boardRules.js';

/**
 * CHARACTERIZATION EXTRACTION (M0).
 *
 * The card effect tables below are exact copies of `chanceEffects` and
 * `communityEffects` from server.ts (lines 312-488 at the time of writing).
 * The original callbacks called `io.to(...).emit(...)` directly; here the same
 * emissions are recorded into an out-parameter `events` array so the effect can
 * be evaluated without a socket server. Ordering and payloads are identical.
 *
 * `io.to(room.name).emit` and `io.to(roomName).emit` both address the same room,
 * so both are recorded the same way.
 */

export type CardEvent = { event: string; payload?: unknown };

export type CardDeck = 'chance' | 'community';

type EmitFn = (event: string, payload?: unknown) => void;

export const chanceEffects: Record<number, (player: Player, room: Room, emit: EmitFn) => void> = {
  1: (p, room, emit) => {
    // GO
    p.position = 0;
    p.money += 200;
    emit("collect-money", { uid: p.uid, reason: "card" });
  },
  2: (p, room, emit) => {
    // Bagan (pass GO if wrapping)
    if (p.position > 34) {
      p.money += 200;
      emit("collect-money", { uid: p.uid, reason: "card" });
    }
    p.position = 34;
  },
  3: (p, room, emit) => {
    // Maymyo (pass GO if wrapping)
    if (p.position > 24) {
      p.money += 200;
      emit("collect-money", { uid: p.uid, reason: "card" });
    }
    p.position = 24;
  },
  4: (p) => {
    // nearest utility
    p.position = nearestUtility(p.position);
  },
  5: (p) => {
    // nearest railroad
    p.position = nearestCell(p.position);
  },
  6: (p) => {
    p.money += 50;
  },
  7: (p) => {
    p.inventory.chanceCards.push(7);
  },
  8: (p, room, emit) => {
    p.position = (p.position - 3 + 40) % 40;

    if (p.position === 0) {
      p.money += 200;
      emit("collect-money", { uid: p.uid, reason: "card" });
    } else if (p.position === 33) {
      p.inCardDraw = true;
      emit("before-draw", { type: "community", uid: p.uid });
    } else if (p.position === 38) {
      p.money -= 100;
      emit("tax-paid", { uid: p.uid, amount: 100 });
    } else if (p.position === 4) {
      p.money -= 200;
      emit("tax-paid", { uid: p.uid, amount: 200 });
    }
  },
  9: (p) => {
    p.position = 10;
  },
  10: (p) => {
    p.money -= 25;
  },
  11: (p) => {
    p.money -= 15;
  },
  12: (p) => {
    p.position = 35;
  },
  13: (p) => {
    p.position = 39;
  },
  14: (p, room) => {
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money -= 50 * others.length;
    others.forEach((pl: Player) => (pl.money += 50));
  },
  15: (p) => {
    p.money += 150;
  },
  16: (p) => {
    p.money += 100;
  },
};

export const communityEffects: Record<number, (player: Player, room: Room, emit: EmitFn) => void> = {
  1: (p, room, emit) => {
    p.position = 0;
    p.money += 200;
    emit("collect-money", { uid: p.uid, reason: "card" });
  },
  2: (p) => {
    p.money += 200;
  },
  3: (p) => {
    p.money -= 50;
  },
  4: (p) => {
    p.money += 50;
  },
  5: (p) => {
    p.inventory.communityChestCards.push(5);
  },
  6: (p) => {
    p.position = 10;
  },
  7: (p, room) => {
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money += 50 * others.length;
    others.forEach((pl: Player) => (pl.money -= 50));
  },
  8: (p) => {
    p.money += 100;
  },
  9: (p) => {
    p.money += 20;
  },
  10: (p, room) => {
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money += 10 * others.length;
    others.forEach((pl: Player) => (pl.money -= 10));
  },
  11: (p) => {
    p.money += 100;
  },
  12: (p) => {
    p.money -= 100;
  },
  13: (p) => {
    p.money -= 50;
  },
  14: (p) => {
    p.money += 25;
  },
  15: (p) => {
    p.money += 10;
  },
  16: (p) => {
    p.money += 100;
  },
};

export const CARD_DECK_SIZE = 16;

/**
 * Mirrors steps 2-4 of the original `applyCardEffect`: resolve the player,
 * pick the deck, reset inCardDraw, then run the effect. Returns null when the
 * call must fall through to the "nothing happened" path (missing room, missing
 * player, or an unknown card id) - exactly what the original does implicitly.
 */
export const resolveCardEffect = (
  room: Room | undefined,
  uid: string,
  deckType: string,
  cardId: number,
): { player: Player; deck: CardDeck; oldPosition: number; events: CardEvent[] } | null => {
  if (!room) return null;

  const player = room.players.find((p) => p.uid === uid);
  if (!player) return null;

  const effectMap = deckType === "chance" ? chanceEffects : communityEffects;

  if (!effectMap[cardId]) return null;

  const emit: EmitFn = (event, payload) => events.push({ event, payload });
  const events: CardEvent[] = [];
  const oldPosition = player.position;

  player.inCardDraw = false;
  effectMap[cardId](player, room, emit);

  return {
    player,
    deck: deckType === "chance" ? "chance" : "community",
    oldPosition,
    events,
  };
};