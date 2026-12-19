import type { Room, Player } from '../src/types/index.js';

const PALETTE = ['#FF0000', '#00FF00', '#0000FF', '#FFFF00'];

export const makePlayer = (uid: string, overrides: Partial<Player> & { properties?: number[]; chanceCards?: number[]; communityCards?: number[] } = {}): Player => {
  const { properties = [], chanceCards = [], communityCards = [], ...rest } = overrides;
  return {
    uid,
    name: `Player ${uid}`,
    identifier: `id-${uid}`,
    socketId: `socket-${uid}`,
    money: 1500,
    position: 0,
    inCardDraw: false,
    isActive: false,
    inventory: { chanceCards, communityChestCards: communityCards, properties },
    ...rest,
  };
};

export const makeRoom = (players: Player[], overrides: Partial<Room> = {}): Room => ({
  name: 'test-room',
  players,
  maxPlayers: 6,
  status: 'in-game',
  ...overrides,
});

export const chanceCardIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
export const communityCardIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

export { PALETTE };