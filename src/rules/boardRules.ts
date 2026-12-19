import type { Player } from '../types/index.js';

/**
 * CHARACTERIZATION EXTRACTION (M0).
 *
 * `railroads`, `utilities`, `nearestCell` and `nearestUtility` were exported
 * from gameLogic.ts. They are pure board lookups with no state dependency, so
 * they now live here and gameLogic.ts re-exports them unchanged.
 */

export type PlayerLike = Pick<Player, 'position'>;

export const railroads = [5, 15, 25, 35];

export const nearestCell = (current: number) => {
  for (const r of railroads) {
    if (r > current) {
      return r;
    }
  }
  return railroads[0]; // wrap around
};

export const utilities = [12, 28];

export const nearestUtility = (current: number) => {
  for (const u of utilities) {
    if (u > current) {
      return u;
    }
  }
  return utilities[0]; // wrap around
};