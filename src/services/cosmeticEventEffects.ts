import { colorGroups } from '../utils/constants.js';

/**
 * Authoritative cosmetic event effects.
 *
 * The three event-driven effects are tied to one specific gameplay trigger each
 * and are resolved exclusively from the server-side room player's equipped
 * cosmetics. Client payloads can never supply the effect ID or the player.
 */
export type CosmeticEventTrigger =
  | 'property-set-completed'
  | 'rent-collected'
  | 'dice-rolled';

export type CosmeticEventEffectId =
  | 'effect_lightning'
  | 'effect_golden_shower'
  | 'effect_dragon_fire';

export const COSMETIC_EVENT_TRIGGER_EFFECT: Readonly<Record<CosmeticEventTrigger, CosmeticEventEffectId>> = {
  'property-set-completed': 'effect_lightning',
  'rent-collected': 'effect_golden_shower',
  'dice-rolled': 'effect_dragon_fire',
};

export type CosmeticEventExtra = {
  color?: string;
  propertyIndices?: number[];
  propertyIndex?: number;
  amount?: number;
  fromUid?: string;
  dice?: number;
};

export type CosmeticEventEffectPayload = {
  eventId: string;
  effect: CosmeticEventEffectId;
  trigger: CosmeticEventTrigger;
  uid: string;
  playerName: string;
  emittedAt: number;
} & CosmeticEventExtra;

type CosmeticEffectPlayer = {
  uid: string;
  name: string;
  equippedItems?: { effect?: unknown } | null;
};

let eventSequence = 0;

export const createCosmeticEventId = (
  trigger: CosmeticEventTrigger,
  now: number = Date.now(),
): string => {
  eventSequence += 1;
  return `cosmetic:${trigger}:${now}:${eventSequence}`;
};

/**
 * Returns every color/rail/utility group the supplied property list completes.
 * Groups are keyed exactly as in the shared `colorGroups` table.
 */
export const getCompletedColorGroups = (properties: readonly number[]): string[] => {
  const owned = new Set(properties);
  return Object.entries(colorGroups)
    .filter(([, indices]) => indices.every((index) => owned.has(index)))
    .map(([color]) => color);
};

/**
 * Returns only groups that became complete after an acquisition. Comparing
 * before/after prevents repeated triggers for sets that were already complete
 * (reconnects, rematches, subsequent unrelated purchases, retries).
 */
export const getNewlyCompletedColorGroups = (
  beforeProperties: readonly number[],
  afterProperties: readonly number[],
): string[] => {
  const previouslyCompleted = new Set(getCompletedColorGroups(beforeProperties));
  return getCompletedColorGroups(afterProperties).filter(
    (color) => !previouslyCompleted.has(color),
  );
};

/**
 * Resolves the event effect from the trusted room player and the authoritative
 * trigger. Any missing, malformed, or mismatched effect returns null so a
 * player's equipped cosmetic can only render for the event it belongs to.
 */
export const resolveCosmeticEventEffect = (
  player: CosmeticEffectPlayer | null | undefined,
  trigger: CosmeticEventTrigger,
): CosmeticEventEffectId | null => {
  const expected = COSMETIC_EVENT_TRIGGER_EFFECT[trigger];
  if (!expected || !player) return null;
  const equipped = player.equippedItems?.effect;
  return typeof equipped === 'string' && equipped === expected ? expected : null;
};

export const buildCosmeticEventEffectPayload = (
  player: CosmeticEffectPlayer | null | undefined,
  trigger: CosmeticEventTrigger,
  extra: CosmeticEventExtra = {},
  now: number = Date.now(),
): CosmeticEventEffectPayload | null => {
  const effect = resolveCosmeticEventEffect(player, trigger);
  if (!player || !effect) return null;

  // Trusted identity fields are written last so extras can never override them.
  return {
    ...extra,
    eventId: createCosmeticEventId(trigger, now),
    effect,
    trigger,
    uid: player.uid,
    playerName: player.name,
    emittedAt: now,
  };
};
