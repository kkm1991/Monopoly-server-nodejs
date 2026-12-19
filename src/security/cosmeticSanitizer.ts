/**
 * Sanitising client-supplied equipped cosmetics (Effect Equip, Phase B).
 *
 * The `update-cosmetics` socket handler previously did:
 *
 *     player.equippedItems = equippedItems;
 *
 * i.e. it replaced the authoritative room state with whatever object the
 * client sent. Identity was checked, but the *values* were not: a client could
 * send any string for any slot, or add slots that do not exist.
 *
 * This module answers "what, if anything, from this payload may be adopted?".
 * It is deliberately strict and deliberately small:
 *
 *   - only the four known slots are accepted
 *   - unknown extra keys are rejected (the whole payload is refused, not
 *     silently filtered — filtering would hide an attack from the logs)
 *   - each value must be a valid id for its slot
 *   - an id from the wrong category can never land in another slot
 *
 * Ownership is NOT decided here. The socket event is a mid-game convenience
 * sync; the REST equip API is the ownership gate for anything persistent.
 * There the item must exist in `user_cosmetics` for that user, and an effect
 * must be an active `effect` catalogue row. Reusing that guarantee here is
 * what the `validateCosmetics` callback hook below is for — a caller that has
 * a trusted ownership source may pass it, and anything it rejects is refused.
 */

/** The slots a player may equip. Ordered so the shape of a payload is stable. */
export const COSMETIC_SLOTS = ["dice_skin", "board_theme", "avatar", "effect"] as const;

export type CosmeticSlot = (typeof COSMETIC_SLOTS)[number];

/** What the client is allowed to send: every slot, as a string. */
export interface CosmeticPayload {
  dice_skin?: unknown;
  board_theme?: unknown;
  avatar?: unknown;
  effect?: unknown;
}

/** The normalised result: every slot present, every value a string. */
export type EquippedCosmetics = Record<CosmeticSlot, string>;

export interface SanitizeResult {
  ok: boolean;
  /** Present only when ok is true. */
  value?: EquippedCosmetics;
  /** Present only when ok is false — safe to log, never sent to clients. */
  reason?: string;
}

/** Sentinel meaning "nothing equipped in this slot". */
export const DEFAULT_COSMETIC = "default";

/**
 * Per-slot id shape. Mirrors the catalogue prefixes:
 *   dice_*  -> dice_skin
 *   theme_* -> board_theme
 *   avatar_*-> avatar
 *   effect_*-> effect
 *
 * The prefix check is what stops a dice_skin from being written into the
 * board_theme slot even if a caller forgets to check the type.
 */
const SLOT_PREFIX: Record<CosmeticSlot, string> = {
  dice_skin: "dice_",
  board_theme: "theme_",
  avatar: "avatar_",
  effect: "effect_",
};

/** True when `value` is a well-formed id for `slot` (or the 'default' sentinel). */
export function isValidCosmeticValue(slot: CosmeticSlot, value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 100) return false;
  if (value === DEFAULT_COSMETIC) return true;
  const prefix = SLOT_PREFIX[slot];
  if (!value.startsWith(prefix)) return false;
  // Remaining characters must be id-safe: no whitespace, no SQL/path noise.
  return /^[a-z0-9_-]+$/.test(value);
}

export interface SanitizeOptions {
  /**
   * Optional ownership gate. Called only with values that already passed the
   * shape check. Return false to reject that value. A caller that has no
   * trusted ownership source should omit this and rely on the REST API.
   */
  validate?: (slot: CosmeticSlot, value: string) => boolean | Promise<boolean>;
}

/**
 * Validates a client-supplied equipped-cosmetics payload against the current
 * state, returning the value that may be adopted.
 *
 * `current` is the player's existing authoritative cosmetics. A slot the client
 * omitted keeps its current value, so a partial payload is possible without
 * ever clearing a slot by accident.
 */
export async function sanitizeEquippedItems(
  payload: unknown,
  current: Partial<EquippedCosmetics> | undefined,
  options: SanitizeOptions = {},
): Promise<SanitizeResult> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, reason: "equippedItems must be an object" };
  }

  const input = payload as Record<string, unknown>;

  // Reject unknown keys outright. Silently dropping them would let a caller
  // probe for accepted fields, and would hide a malformed client.
  for (const key of Object.keys(input)) {
    if (!(COSMETIC_SLOTS as readonly string[]).includes(key)) {
      return { ok: false, reason: `unknown cosmetic slot: ${key}` };
    }
  }

  const next: EquippedCosmetics = {
    dice_skin: current?.dice_skin ?? DEFAULT_COSMETIC,
    board_theme: current?.board_theme ?? DEFAULT_COSMETIC,
    avatar: current?.avatar ?? DEFAULT_COSMETIC,
    effect: current?.effect ?? DEFAULT_COSMETIC,
  };

  for (const slot of COSMETIC_SLOTS) {
    if (!(slot in input)) continue;
    const value = input[slot];

    if (!isValidCosmeticValue(slot, value)) {
      return { ok: false, reason: `invalid value for ${slot}` };
    }

    const stringValue = value as string;

    if (options.validate && stringValue !== DEFAULT_COSMETIC) {
      const allowed = await options.validate(slot, stringValue);
      if (!allowed) {
        return { ok: false, reason: `not owned: ${slot}` };
      }
    }

    next[slot] = stringValue;
  }

  return { ok: true, value: next };
}
