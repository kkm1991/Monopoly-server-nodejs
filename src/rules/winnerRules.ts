import type { Player } from '../types/index.js';
import { propertyRentData } from '../utils/constants.js';

/**
 * CHARACTERIZATION EXTRACTION (M0).
 *
 * `findWealthiestPlayer` is the body of the custom game-timer callback in
 * gameLogic.ts (startGameTimer) extracted verbatim: total wealth is cash plus
 * the face value (originalPrice) of every owned property, and the first player
 * with the strictly highest total wins the tie. Buildings are NOT counted.
 *
 * `checkWinConditionForRoom` is the last-standing rule from gameLogic.ts.
 */

export const playerWealth = (player: Player): number => {
  let wealth = player.money;

  if (player.inventory?.properties) {
    player.inventory.properties.forEach(propIdx => {
      const propData = propertyRentData[propIdx];
      if (propData) {
        wealth += propData.originalPrice;
      }
    });
  }

  return wealth;
};

export const findWealthiestPlayer = (players: Player[]): Player | undefined => {
  if (players.length === 0) return undefined;

  let wealthiestPlayer = players[0];
  let maxWealth = -1;

  for (const player of players) {
    const wealth = playerWealth(player);
    if (wealth > maxWealth) {
      maxWealth = wealth;
      wealthiestPlayer = player;
    }
  }

  return wealthiestPlayer;
};