import { describe, it, expect } from 'vitest';
import { calculateRent, hasColorMonopoly, findPropertyOwner } from '../rentRules.js';
import { makeRoom, makePlayer } from '../../../test/helpers.js';

describe('calculateRent - invalid data and ownership', () => {
  it('returns a zero result for an index with no rent data', () => {
    const room = makeRoom([makePlayer('a', { properties: [1] })]);
    expect(calculateRent(room, 2, room.name)).toEqual({
      rentAmount: 0, owner: null, hasMonopoly: false, hasHotel: false, baseRent: 0, buildingLevel: 0, houseCount: 0,
    });
  });

  it('returns a zero result for an index out of range', () => {
    const room = makeRoom([makePlayer('a', { properties: [1] })]);
    expect(calculateRent(room, 99, room.name).rentAmount).toBe(0);
  });

  it('returns a zero result when the property is unowned', () => {
    const room = makeRoom([makePlayer('a'), makePlayer('b')]);
    const result = calculateRent(room, 1, room.name);
    expect(result.owner).toBeNull();
    expect(result.rentAmount).toBe(0);
  });

  it('returns a zero result for an empty room', () => {
    expect(calculateRent(makeRoom([]), 1, 'room').rentAmount).toBe(0);
  });
});

describe('calculateRent - normal rent', () => {
  it('charges the base rent for a single owned property', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1] }), makePlayer('other')]);
    const result = calculateRent(room, 1, room.name);
    expect(result.owner?.uid).toBe('owner');
    expect(result.hasMonopoly).toBe(false);
    expect(result.hasHotel).toBe(false);
    expect(result.houseCount).toBe(0);
    expect(result.rentAmount).toBe(4);
    expect(result.baseRent).toBe(4);
  });

  it('charges base rent for every plain property when no group is complete', () => {
    const room = makeRoom([
      makePlayer('owner', { properties: [1, 6, 11, 16, 21, 26, 31, 37] }),
      makePlayer('other'),
    ]);
    const expected: Record<number, number> = { 1: 4, 6: 8, 11: 12, 16: 14, 21: 18, 26: 22, 31: 26, 37: 35 };
    for (const [idx, rent] of Object.entries(expected)) {
      const result = calculateRent(room, Number(idx), room.name);
      expect(result.hasMonopoly).toBe(false);
      expect(result.rentAmount).toBe(rent);
    }
  });
});

describe('calculateRent - monopoly doubling', () => {
  it('doubles base rent when the owner holds the whole brown group', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1, 3] }), makePlayer('other')]);
    const result = calculateRent(room, 1, room.name);
    expect(result.hasMonopoly).toBe(true);
    expect(result.rentAmount).toBe(8);
    expect(result.baseRent).toBe(4);
  });

  it('doubles both properties of the dark blue group', () => {
    const room = makeRoom([makePlayer('owner', { properties: [37, 39] }), makePlayer('other')]);
    expect(calculateRent(room, 37, room.name).rentAmount).toBe(70);
    expect(calculateRent(room, 39, room.name).rentAmount).toBe(100);
  });

  it('requires the complete three-property group', () => {
    const twoOfThree = makeRoom([makePlayer('owner', { properties: [6, 8] }), makePlayer('other')]);
    expect(calculateRent(twoOfThree, 6, twoOfThree.name).hasMonopoly).toBe(false);
    expect(calculateRent(twoOfThree, 6, twoOfThree.name).rentAmount).toBe(8);

    const full = makeRoom([makePlayer('owner', { properties: [6, 8, 9] }), makePlayer('other')]);
    expect(calculateRent(full, 6, full.name).hasMonopoly).toBe(true);
    expect(calculateRent(full, 6, full.name).rentAmount).toBe(16);
    expect(calculateRent(full, 9, full.name).rentAmount).toBe(20);
  });

  it('P-6: does not double when a building level is present', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1, 3] }), makePlayer('other')]);
    const result = calculateRent(room, 1, room.name, 0, 1);
    expect(result.hasMonopoly).toBe(true);
    expect(result.rentAmount).toBe(20); // houseRents[0], not doubled
  });
});
describe('calculateRent - railroads', () => {
  it('scales 25 / 50 / 100 / 200 with the number owned', () => {
    const counts: Array<[number[], number]> = [
      [[5], 25],
      [[5, 15], 50],
      [[5, 15, 25], 100],
      [[5, 15, 25, 35], 200],
    ];
    for (const [rails, expected] of counts) {
      const room = makeRoom([makePlayer('owner', { properties: rails }), makePlayer('other')]);
      const result = calculateRent(room, 5, room.name);
      expect(result.rentAmount).toBe(expected);
    }
  });

  it('derives rent from the owner, not from the property being visited', () => {
    const room = makeRoom([makePlayer('owner', { properties: [5, 15] }), makePlayer('other')]);
    expect(calculateRent(room, 5, room.name).rentAmount).toBe(50);
    expect(calculateRent(room, 15, room.name).rentAmount).toBe(50);
  });

  it('returns no rent for a railroad index nobody owns', () => {
    const room = makeRoom([makePlayer('owner', { properties: [15, 25] }), makePlayer('other')]);
    expect(calculateRent(room, 5, room.name).rentAmount).toBe(0);
  });

  it('reports a rail monopoly and returns it undoubled', () => {
    const room = makeRoom([makePlayer('owner', { properties: [5, 15, 25, 35] }), makePlayer('other')]);
    const result = calculateRent(room, 15, room.name);
    expect(result.hasMonopoly).toBe(true);
    expect(result.rentAmount).toBe(200);
    expect(result.baseRent).toBe(25);
  });

  it('P-3: ignores building levels on railroads', () => {
    const room = makeRoom([makePlayer('owner', { properties: [5] }), makePlayer('other')]);
    expect(calculateRent(room, 5, room.name, 7, 5).rentAmount).toBe(25);
  });
});

describe('calculateRent - utilities', () => {
  it('multiplies the dice roll by 4 without a utility monopoly', () => {
    const room = makeRoom([makePlayer('owner', { properties: [12] }), makePlayer('other')]);
    expect(calculateRent(room, 12, room.name, 7).rentAmount).toBe(28);
    expect(calculateRent(room, 12, room.name, 12).rentAmount).toBe(48);
  });

  it('multiplies the dice roll by 10 with both utilities', () => {
    const room = makeRoom([makePlayer('owner', { properties: [12, 28] }), makePlayer('other')]);
    const result = calculateRent(room, 12, room.name, 7);
    expect(result.hasMonopoly).toBe(true);
    expect(result.rentAmount).toBe(70);
    expect(calculateRent(room, 28, room.name, 11).rentAmount).toBe(110);
  });

  it('returns 0 for a dice roll of 0, as passed by card movement', () => {
    const room = makeRoom([makePlayer('owner', { properties: [12, 28] }), makePlayer('other')]);
    expect(calculateRent(room, 12, room.name, 0).rentAmount).toBe(0);
  });

  it('ignores building levels on utilities', () => {
    const room = makeRoom([makePlayer('owner', { properties: [12] }), makePlayer('other')]);
    expect(calculateRent(room, 12, room.name, 5, 5).rentAmount).toBe(20);
  });
});

describe('calculateRent - houses and hotels', () => {
  it('charges the matching house rent for levels 1 to 4', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1, 3] }), makePlayer('other')]);
    const expected = [20, 60, 180, 320];
    for (let level = 1; level <= 4; level++) {
      const result = calculateRent(room, 1, room.name, 0, level);
      expect(result.rentAmount).toBe(expected[level - 1]);
      expect(result.houseCount).toBe(level);
      expect(result.hasHotel).toBe(false);
    }
  });

  it('charges the hotel rent for level 5', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1, 3] }), makePlayer('other')]);
    const result = calculateRent(room, 1, room.name, 0, 5);
    expect(result.hasHotel).toBe(true);
    expect(result.houseCount).toBe(0);
    expect(result.rentAmount).toBe(450);
  });

  it('P-5: treats out-of-range building levels as no buildings', () => {
    const room = makeRoom([makePlayer('owner', { properties: [1, 3] }), makePlayer('other')]);
    // 6 houses and a negative level both fall through to base rent, which the
    // monopoly bonus then doubles (4 -> 8).
    expect(calculateRent(room, 1, room.name, 0, 6).rentAmount).toBe(8);
    expect(calculateRent(room, 1, room.name, 0, 6).houseCount).toBe(0);
    expect(calculateRent(room, 1, room.name, 0, -1).rentAmount).toBe(8);
    expect(calculateRent(room, 1, room.name, 0, -1).houseCount).toBe(0);
  });
});
describe('hasColorMonopoly', () => {
  it('is false for an unknown colour group', () => {
    const room = makeRoom([makePlayer('a', { properties: [1, 3] })]);
    expect(hasColorMonopoly(room, 'a', '#FFFFFF')).toBe(false);
  });

  it('is false when the player is not in the room', () => {
    const room = makeRoom([makePlayer('a', { properties: [1, 3] })]);
    expect(hasColorMonopoly(room, 'missing', '#955436')).toBe(false);
  });

  it('is true for rail and utility groups when fully owned', () => {
    const room = makeRoom([makePlayer('a', { properties: [5, 15, 25, 35, 12, 28] })]);
    expect(hasColorMonopoly(room, 'a', 'rail')).toBe(true);
    expect(hasColorMonopoly(room, 'a', 'utility')).toBe(true);
  });

  it('is false when a player holds only part of a group', () => {
    const room = makeRoom([makePlayer('a', { properties: [1] })]);
    expect(hasColorMonopoly(room, 'a', '#955436')).toBe(false);
  });
});

describe('findPropertyOwner', () => {
  it('returns the player holding the index', () => {
    const room = makeRoom([makePlayer('a', { properties: [7] }), makePlayer('b')]);
    expect(findPropertyOwner(room, 7)?.uid).toBe('a');
  });

  it('returns null when nobody holds the index', () => {
    expect(findPropertyOwner(makeRoom([makePlayer('a')]), 7)).toBeNull();
  });
});