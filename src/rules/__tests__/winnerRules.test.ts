import { describe, it, expect } from 'vitest';
import { checkWinConditionForRoom } from '../rentRules.js';
import { findWealthiestPlayer, playerWealth } from '../winnerRules.js';
import { makeRoom, makePlayer } from '../../../test/helpers.js';

describe('checkWinConditionForRoom - last-standing victory', () => {
  it('has no winner for a missing room', () => {
    expect(checkWinConditionForRoom(undefined)).toEqual({ hasWinner: false });
  });

  it('has no winner while the room is waiting or finished', () => {
    expect(checkWinConditionForRoom(makeRoom([makePlayer('a')], { status: 'waiting' })).hasWinner).toBe(false);
    expect(checkWinConditionForRoom(makeRoom([makePlayer('a')], { status: 'finished' })).hasWinner).toBe(false);
  });

  it('has no winner with more than one active player', () => {
    expect(checkWinConditionForRoom(makeRoom([makePlayer('a'), makePlayer('b')], { status: 'in-game' })).hasWinner).toBe(false);
  });

  it('declares last-standing victory when one player remains', () => {
    const room = makeRoom([
      makePlayer('a'),
      makePlayer('b', { surrendered: true }),
      makePlayer('c', { bankrupt: true }),
    ], { status: 'in-game' });
    const result = checkWinConditionForRoom(room);
    expect(result.hasWinner).toBe(true);
    expect(result.winner?.uid).toBe('a');
  });

  it('counts disconnected players as still active', () => {
    const room = makeRoom([makePlayer('a'), makePlayer('b', { disconnected: true })], { status: 'in-game' });
    expect(checkWinConditionForRoom(room).hasWinner).toBe(false);
  });

  it('has no winner for an empty room', () => {
    expect(checkWinConditionForRoom(makeRoom([], { status: 'in-game' })).hasWinner).toBe(false);
  });

  it('declares a disconnected last player as the winner', () => {
    const room = makeRoom([
      makePlayer('a', { disconnected: true }),
      makePlayer('b', { bankrupt: true }),
    ], { status: 'in-game' });
    expect(checkWinConditionForRoom(room).winner?.uid).toBe('a');
  });

  it('has no winner when every player is out', () => {
    const room = makeRoom([
      makePlayer('a', { bankrupt: true }),
      makePlayer('b', { surrendered: true }),
    ], { status: 'in-game' });
    expect(checkWinConditionForRoom(room).hasWinner).toBe(false);
  });
});

describe('playerWealth and findWealthiestPlayer - time-limit victory', () => {
  it('counts cash only when no properties are owned', () => {
    expect(playerWealth(makePlayer('a', { money: 900 }))).toBe(900);
  });

  it('adds the face value of owned properties', () => {
    expect(playerWealth(makePlayer('a', { money: 100, properties: [1, 39] }))).toBe(100 + 60 + 400);
  });

  it('ignores indices without price data', () => {
    expect(playerWealth(makePlayer('a', { money: 100, properties: [2, 7] }))).toBe(100);
  });

  it('selects the richest player', () => {
    const players = [
      makePlayer('poor', { money: 200 }),
      makePlayer('rich', { money: 100, properties: [39] }),
    ];
    expect(findWealthiestPlayer(players)?.uid).toBe('rich');
  });

  it('property value can beat raw cash', () => {
    const players = [
      makePlayer('cash', { money: 450 }),
      makePlayer('land', { money: 100, properties: [39] }),
    ];
    expect(findWealthiestPlayer(players)?.uid).toBe('land');
  });

  it('keeps the first player on a tie', () => {
    const players = [makePlayer('first', { money: 500 }), makePlayer('second', { money: 500 })];
    expect(findWealthiestPlayer(players)?.uid).toBe('first');
  });

  it('ignores bankrupt and surrendered players because the caller filters first', () => {
    const active = [makePlayer('a', { money: 10 })];
    expect(findWealthiestPlayer(active)?.uid).toBe('a');
  });

  it('returns undefined for an empty list', () => {
    expect(findWealthiestPlayer([])).toBeUndefined();
  });
});