import type { Room, Player } from '../types/index.js';
import { propertyRentData, colorGroups } from '../utils/constants.js';

/**
 * CHARACTERIZATION EXTRACTION (M0).
 *
 * These functions are byte-for-byte behaviour copies of the logic that previously
 * lived in src/services/gameLogic.ts. The only change is that the room is passed
 * explicitly instead of being looked up from the module-level `rooms` map, which
 * is what makes them pure and testable.
 *
 * Do not change behaviour here without a failing test that documents the change.
 * Known suspicious behaviours are listed in docs/M0_TESTING_FOUNDATION.md
 * under "Potential bugs discovered" - they are preserved deliberately.
 */

export const findPropertyOwner = (room: Room, propertyIndex: number): Player | null => {
  return room.players.find((p) => p.inventory?.properties?.includes(propertyIndex)) || null;
};

export const hasColorMonopoly = (room: Room, playerUid: string, color: string): boolean => {
  const propertiesInColor = colorGroups[color];
  if (!propertiesInColor) return false;

  const player = room.players.find(p => p.uid === playerUid);
  if (!player) return false;

  return propertiesInColor.every(idx => player.inventory?.properties?.includes(idx));
};

export type RentResult = {
  rentAmount: number;
  owner: Player | null;
  hasMonopoly: boolean;
  hasHotel: boolean;
  baseRent: number;
  buildingLevel: number;
  houseCount: number;
};

const EMPTY_RENT: RentResult = {
  rentAmount: 0,
  owner: null,
  hasMonopoly: false,
  hasHotel: false,
  baseRent: 0,
  buildingLevel: 0,
  houseCount: 0,
};

export const calculateRent = (
  room: Room,
  propertyIndex: number,
  roomName: string,
  diceRoll: number = 0,
  buildingLevel: number = 0
): RentResult => {
  const rentInfo = propertyRentData[propertyIndex];
  if (!rentInfo) {
    return { ...EMPTY_RENT };
  }

  const owner = findPropertyOwner(room, propertyIndex);
  if (!owner) {
    return { ...EMPTY_RENT };
  }

  const hasMonopoly = hasColorMonopoly(room, owner.uid, rentInfo.color);
  const hasHotel = buildingLevel === 5;
  const houseCount = buildingLevel > 0 && buildingLevel < 5 ? buildingLevel : 0;

  const originalBaseRent = rentInfo.rent;
  let baseRent = rentInfo.rent;
  if (hasHotel) {
    baseRent = rentInfo.hotelRent;
  } else if (houseCount > 0) {
    baseRent = rentInfo.houseRents[houseCount - 1];
  }

  if (rentInfo.color === "rail") {
    const railroadsOwned = owner.inventory.properties.filter(p => [5, 15, 25, 35].includes(p)).length;
    baseRent = 25 * Math.pow(2, railroadsOwned - 1);
  }

  if (rentInfo.color === "utility") {
    const multiplier = hasMonopoly ? 10 : 4;
    baseRent = multiplier * diceRoll;
  }

  // Monopoly 2x bonus only applies to base rent (no houses/hotels)
  const hasBuildings = hasHotel || houseCount > 0;
  const rentAmount = (hasMonopoly && !hasBuildings && rentInfo.color !== "utility" && rentInfo.color !== "rail") ? baseRent * 2 : baseRent;
  return { rentAmount, owner, hasMonopoly, hasHotel, baseRent: originalBaseRent, buildingLevel, houseCount };
};

export const checkWinConditionForRoom = (room: Room | undefined): { hasWinner: boolean; winner?: Player } => {
  if (!room || room.status !== "in-game") return { hasWinner: false };

  const activePlayers = room.players.filter(p => !p.surrendered && !p.bankrupt);
  if (activePlayers.length === 1) {
    return { hasWinner: true, winner: activePlayers[0] };
  }

  return { hasWinner: false };
};