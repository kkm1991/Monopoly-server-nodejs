import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildCosmeticEventEffectPayload,
  createCosmeticEventId,
  getCompletedColorGroups,
  getNewlyCompletedColorGroups,
  resolveCosmeticEventEffect,
} from '../cosmeticEventEffects.js';

const serverSource = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');

const player = (effect?: unknown) => ({
  uid: 'trusted-uid',
  name: 'Trusted Player',
  equippedItems: { effect },
});

describe('cosmetic event effect resolution', () => {
  it('maps each trigger to its exact equipped event effect', () => {
    expect(resolveCosmeticEventEffect(player('effect_lightning'), 'property-set-completed')).toBe(
      'effect_lightning',
    );
    expect(resolveCosmeticEventEffect(player('effect_golden_shower'), 'rent-collected')).toBe(
      'effect_golden_shower',
    );
    expect(resolveCosmeticEventEffect(player('effect_dragon_fire'), 'dice-rolled')).toBe(
      'effect_dragon_fire',
    );
  });

  it('does not render a cosmetic for a mismatched trigger', () => {
    expect(resolveCosmeticEventEffect(player('effect_lightning'), 'rent-collected')).toBeNull();
    expect(resolveCosmeticEventEffect(player('effect_golden_shower'), 'dice-rolled')).toBeNull();
    expect(resolveCosmeticEventEffect(player('effect_dragon_fire'), 'property-set-completed')).toBeNull();
  });

  it('ignores victory, default, missing, malformed, and unknown effects for event triggers', () => {
    const values: unknown[] = [
      undefined,
      null,
      '',
      'default',
      'effect_confetti',
      'effect_fireworks',
      'effect_cherry_blossom',
      'effect_unknown',
      'effect_lightning ',
      'Effect_Lightning',
      'not-an-effect',
      0,
      123,
      true,
      {},
      [],
    ];
    for (const value of values) {
      expect(resolveCosmeticEventEffect(player(value), 'property-set-completed')).toBeNull();
      expect(resolveCosmeticEventEffect(player(value), 'rent-collected')).toBeNull();
      expect(resolveCosmeticEventEffect(player(value), 'dice-rolled')).toBeNull();
    }
    expect(resolveCosmeticEventEffect(null, 'dice-rolled')).toBeNull();
    expect(resolveCosmeticEventEffect(undefined, 'rent-collected')).toBeNull();
    expect(resolveCosmeticEventEffect({ uid: 'x', name: 'x' }, 'dice-rolled')).toBeNull();
  });
});

describe('cosmetic event payload', () => {
  it('uses the trusted player identity and exact event effect', () => {
    const payload = buildCosmeticEventEffectPayload(
      player('effect_golden_shower'),
      'rent-collected',
      { fromUid: 'payer-uid', amount: 35, propertyIndex: 1 },
      123456,
    );

    expect(payload).not.toBeNull();
    expect(payload?.effect).toBe('effect_golden_shower');
    expect(payload?.trigger).toBe('rent-collected');
    expect(payload?.uid).toBe('trusted-uid');
    expect(payload?.playerName).toBe('Trusted Player');
    expect(payload?.fromUid).toBe('payer-uid');
    expect(payload?.amount).toBe(35);
    expect(payload?.propertyIndex).toBe(1);
    expect(payload?.emittedAt).toBe(123456);
    expect(typeof payload?.eventId).toBe('string');
    expect(payload?.eventId).toContain('rent-collected');
  });

  it('returns null when the player is not equipped with the matching event effect', () => {
    expect(
      buildCosmeticEventEffectPayload(player('effect_confetti'), 'rent-collected'),
    ).toBeNull();
    expect(buildCosmeticEventEffectPayload(null, 'dice-rolled')).toBeNull();
  });

  it('never allows extras to override trusted identity or effect fields', () => {
    const payload = buildCosmeticEventEffectPayload(
      player('effect_lightning'),
      'property-set-completed',
      {
        uid: 'forged-uid',
        playerName: 'Forged Name',
        effect: 'effect_dragon_fire',
        trigger: 'dice-rolled',
        eventId: 'forged-event',
      } as any,
      1000,
    );

    expect(payload?.uid).toBe('trusted-uid');
    expect(payload?.playerName).toBe('Trusted Player');
    expect(payload?.effect).toBe('effect_lightning');
    expect(payload?.trigger).toBe('property-set-completed');
    expect(payload?.eventId).not.toBe('forged-event');
  });

  it('generates unique event IDs for repeated triggers', () => {
    const first = createCosmeticEventId('dice-rolled', 777);
    const second = createCosmeticEventId('dice-rolled', 777);
    expect(first).not.toBe(second);
  });
});

describe('property set completion detection', () => {
  it('detects a newly completed color group and ignores already completed sets', () => {
    expect(getNewlyCompletedColorGroups([1], [1, 3])).toEqual(['#955436']);
    expect(getNewlyCompletedColorGroups([1, 3], [1, 3])).toEqual([]);
    expect(getNewlyCompletedColorGroups([3], [1, 3])).toEqual(['#955436']);
  });

  it('requires the complete group and supports multi-property groups', () => {
    expect(getNewlyCompletedColorGroups([6, 8], [6, 8, 9])).toEqual(['#AAE0FA']);
    expect(getCompletedColorGroups([5, 15, 25])).toEqual([]);
    expect(getNewlyCompletedColorGroups([5, 15, 25], [5, 15, 25, 35])).toEqual(['rail']);
    expect(getNewlyCompletedColorGroups([12], [12, 28])).toEqual(['utility']);
  });

  it('detects multiple newly completed groups at once', () => {
    expect(getNewlyCompletedColorGroups([1, 6, 8], [1, 3, 6, 8, 9])).toEqual([
      '#955436',
      '#AAE0FA',
    ]);
  });

  it('does not report a set that was lost and re-completed in the same before/after snapshot', () => {
    expect(getNewlyCompletedColorGroups([1, 3], [1, 3, 6])).toEqual([]);
  });
});

describe('server authoritative event triggers', () => {
  it('emits one dedicated server event built from room players, not client payloads', () => {
    expect(serverSource).toContain('const payload = buildCosmeticEventEffectPayload(player, trigger, extra);');
    expect(serverSource).toContain("io.to(roomName).emit('cosmetic-effect-triggered', payload);");
    expect(serverSource).not.toContain('socket.on("cosmetic-effect-triggered"');
    expect(serverSource).not.toContain("socket.on('cosmetic-effect-triggered'");
    expect(serverSource).not.toContain('effect_lightning');
    expect(serverSource).not.toContain('effect_golden_shower');
    expect(serverSource).not.toContain('effect_dragon_fire');
  });

  it('triggers dragon breath only in server dice handlers after a server roll', () => {
    const diceCall = 'emitCosmeticEventEffect(roomName, player, "dice-rolled", { dice });';
    expect(serverSource.split(diceCall).length - 1).toBe(2);
    expect(serverSource).toContain('const dice = Math.floor(Math.random() * 6) + 1;');
    expect(serverSource).toContain('emitCosmeticEventEffect(roomName, player, "dice-rolled", { dice });');
    expect(serverSource).toContain(
      'io.to(roomName).emit("dice-rolled", { uid: botUid, dice });\n  emitCosmeticEventEffect(roomName, player, "dice-rolled", { dice });',
    );
  });

  it('triggers golden shower only for the rent recipient after full rent is transferred', () => {
    const recipientCall =
      'emitCosmeticEventEffect(roomName, rentResult.owner, "rent-collected", {';
    expect(serverSource.split(recipientCall).length - 1).toBe(3);
    expect(serverSource).not.toContain('emitCosmeticEventEffect(roomName, player, "rent-collected"');
    expect(serverSource).not.toContain('emitCosmeticEventEffect(roomName, fromPlayer, "rent-collected"');
    expect(serverSource).not.toContain('emitCosmeticEventEffect(roomName, toPlayer, "rent-collected"');
  });

  it('rejects forced-sale and bankruptcy branches before any golden shower trigger', () => {
    // Every rent-collected call must be inside a full-payment branch, after both
    // money mutations; force-sell/partial-bankruptcy paths never call the helper.
    const recipientCall =
      'emitCosmeticEventEffect(roomName, rentResult.owner, "rent-collected", {';
    let cursor = 0;
    let found = 0;
    while (true) {
      const index = serverSource.indexOf(recipientCall, cursor);
      if (index === -1) break;
      found += 1;
      const context = serverSource.slice(Math.max(0, index - 900), index);
      expect(context).toContain('rentResult.owner.money += rentResult.rentAmount;');
      expect(context).toContain('isPartial: false');
      expect(context).not.toContain('force-sell-required');
      cursor = index + recipientCall.length;
    }
    expect(found).toBe(3);
  });

  it('triggers thunder strike when purchases, auctions, trades, and bot buys complete a set', () => {
    expect(serverSource).toContain('getNewlyCompletedColorGroups');
    expect(serverSource).toContain('emitPropertySetCompletedEffects(roomName, player, beforePurchaseProperties, propertyIndex);');
    expect(serverSource).toContain('emitPropertySetCompletedEffects(\n          roomName,\n          winner,\n          beforeAuctionProperties,\n          auction.propertyIndex,\n        );');
    expect(serverSource).toContain('emitPropertySetCompletedEffects(roomName, fromPlayer, fromBeforeTradeProperties);');
    expect(serverSource).toContain('emitPropertySetCompletedEffects(roomName, toPlayer, toBeforeTradeProperties);');
    expect(serverSource).toContain('emitPropertySetCompletedEffects(\n           roomName,\n           player,\n           beforeBotPurchaseProperties,\n           player.position,\n         );');
  });
});
