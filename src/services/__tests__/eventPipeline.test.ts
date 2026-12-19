import { describe, it, expect } from 'vitest';
import {
  buildCosmeticEventEffectPayload,
  resolveCosmeticEventEffect,
} from '../cosmeticEventEffects.js';

/**
 * Runtime tests for event payload resolution (all trigger/recipient/identity
 * behavior below executes real code). Socket wiring remains covered by the
 * existing source-level guards in cosmeticEventEffects.test.ts.
 */

const player = (uid: string, name: string, effect?: string) => ({
  uid,
  name,
  equippedItems: { effect },
});

describe('event effect pipeline scenarios', () => {
  it('Thunder Strike fires on property-set-completed for the completing player', () => {
    const payload = buildCosmeticEventEffectPayload(
      player('alice', 'Alice', 'effect_lightning'),
      'property-set-completed',
      { color: '#955436', propertyIndices: [1, 3], propertyIndex: 3 },
      2000,
    );

    expect(payload?.effect).toBe('effect_lightning');
    expect(payload?.trigger).toBe('property-set-completed');
    expect(payload?.uid).toBe('alice');
    expect(payload?.playerName).toBe('Alice');
    expect(payload?.color).toBe('#955436');
    expect(payload?.propertyIndices).toEqual([1, 3]);
  });

  it('Golden Rain fires for the rent recipient, not the payer', () => {
    const recipient = buildCosmeticEventEffectPayload(
      player('owner', 'Owner', 'effect_golden_shower'),
      'rent-collected',
      { fromUid: 'payer', propertyIndex: 1, amount: 40 },
      3000,
    );
    const payer = buildCosmeticEventEffectPayload(
      player('payer', 'Payer', 'effect_golden_shower'),
      'rent-collected',
      { fromUid: 'payer', propertyIndex: 1, amount: 40 },
    );

    expect(recipient?.effect).toBe('effect_golden_shower');
    expect(recipient?.fromUid).toBe('payer');
    expect(payer?.uid).toBe('payer');
  });

  it('Dragon Breath fires from the server-confirmed dice roll payload', () => {
    const payload = buildCosmeticEventEffectPayload(
      player('dice-user', 'Dice User', 'effect_dragon_fire'),
      'dice-rolled',
      { dice: 5 },
      4000,
    );

    expect(payload?.effect).toBe('effect_dragon_fire');
    expect(payload?.trigger).toBe('dice-rolled');
    expect(payload?.dice).toBe(5);
    expect(payload?.eventId).toContain('dice-rolled');
  });

  it('rejects wrong trigger/effect combinations and non-triggered cosmetics', () => {
    expect(
      resolveCosmeticEventEffect(player('u', 'U', 'effect_lightning'), 'rent-collected'),
    ).toBeNull();
    expect(
      resolveCosmeticEventEffect(player('u', 'U', 'effect_golden_shower'), 'dice-rolled'),
    ).toBeNull();
    expect(
      resolveCosmeticEventEffect(player('u', 'U', 'effect_dragon_fire'), 'property-set-completed'),
    ).toBeNull();
    expect(
      buildCosmeticEventEffectPayload(
        player('u', 'U', 'effect_confetti'),
        'property-set-completed',
      ),
    ).toBeNull();
  });

  it('isolates multiple players with different equipped event effects', () => {
    const alice = player('alice', 'Alice', 'effect_lightning');
    const bob = player('bob', 'Bob', 'effect_dragon_fire');

    const aliceSet = buildCosmeticEventEffectPayload(alice, 'property-set-completed', {
      color: '#955436',
    });
    const bobDice = buildCosmeticEventEffectPayload(bob, 'dice-rolled', { dice: 3 });

    expect(aliceSet?.uid).toBe('alice');
    expect(aliceSet?.effect).toBe('effect_lightning');
    expect(aliceSet?.trigger).toBe('property-set-completed');
    expect(bobDice?.uid).toBe('bob');
    expect(bobDice?.effect).toBe('effect_dragon_fire');
    expect(bobDice?.trigger).toBe('dice-rolled');
    expect(buildCosmeticEventEffectPayload(alice, 'dice-rolled', { dice: 3 })).toBeNull();
    expect(buildCosmeticEventEffectPayload(bob, 'property-set-completed')).toBeNull();
  });

  it('generates distinct eventIds for repeated equivalent triggers', () => {
    const alice = player('alice', 'Alice', 'effect_dragon_fire');
    const first = buildCosmeticEventEffectPayload(alice, 'dice-rolled', { dice: 2 }, 5000);
    const second = buildCosmeticEventEffectPayload(alice, 'dice-rolled', { dice: 2 }, 5000);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first?.eventId === second?.eventId).toBe(false);
  });
});
