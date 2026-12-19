/**
 * Phase B — injectable decision logic for the `update-cosmetics` socket event.
 *
 * The handler in `server.ts` still owns Socket.IO registration and identity
 * authorization; this module owns the part that fetches the trusted economy
 * record, builds the ownership gate, validates the client payload and updates
 * the player's in-room equipped state. Keeping it free of socket/HTTP imports
 * lets the runtime tests exercise the real decision code with controlled mocks.
 */
import {
  sanitizeEquippedItems,
  COSMETIC_SLOTS,
  DEFAULT_COSMETIC,
  type EquippedCosmetics,
} from "./cosmeticSanitizer.js";
import type { IdentityCheck } from "./socketIdentity.js";

export interface CosmeticsPlayer {
  uid: string;
  name?: string;
  equippedItems?: Partial<EquippedCosmetics>;
}

export interface ResolveCosmeticsInput {
  /** Result of authorizePlayerAction for the authenticated socket. */
  auth: IdentityCheck | undefined;
  /** Players in the room; the resolved player is updated in place on success. */
  players: CosmeticsPlayer[] | undefined;
  /** Client-supplied equippedItems payload, if any. */
  equippedItems?: unknown;
  /** Trusted economy lookup (HTTP in production, a stub in tests). */
  fetchPlayerEconomy: (uid: string) => Promise<any>;
}

export interface CosmeticsUpdateOutcome {
  ok: boolean;
  /** 'updated'/'refreshed' only when ok is true; otherwise why it failed. */
  reason: "updated" | "refreshed" | "forbidden" | "invalid" | "economy-unavailable";
  updated?: boolean;
  player?: CosmeticsPlayer;
  equippedItems?: EquippedCosmetics;
}

/**
 * Builds the complete four-slot equipped state from a trusted economy record.
 * Used both by room create/join/reconnect hydration and by the update handler's
 * trusted fallback, so no path can accidentally reconstruct a three-slot shape
 * that drops `effect`.
 */
export function buildTrustedEquippedItems(
  economyAndCosmetics: any = {},
): EquippedCosmetics {
  return {
    dice_skin: economyAndCosmetics.dice_skin || DEFAULT_COSMETIC,
    board_theme: economyAndCosmetics.board_theme || DEFAULT_COSMETIC,
    avatar: economyAndCosmetics.avatar || DEFAULT_COSMETIC,
    effect: economyAndCosmetics.effect || DEFAULT_COSMETIC,
  };
}

/**
 * Refreshes room players' cosmetics before a game starts without erasing valid
 * existing cosmetics when an economy lookup fails. Only the `equippedItems`
 * slot is merged onto the existing player objects, so identity, money,
 * properties, connection state, bot state and other fields are untouched.
 * A player whose equipped state changes while the lookup is in flight keeps the
 * newer state instead of being overwritten by the older lookup.
 */
export async function refreshPlayersCosmeticsBeforeStart<T extends { uid: string; isBot?: boolean; equippedItems?: any }>(
  players: T[],
  fetchPlayerEconomy: (uid: string) => Promise<any>,
): Promise<T[]> {
  const candidates = players
    .filter((player) => player && !player.isBot)
    .map((player) => ({
      player,
      previousEquippedItems: player.equippedItems,
    }));

  const lookups = await Promise.all(
    candidates.map(async ({ player }) => {
      try {
        const economyAndCosmetics = await fetchPlayerEconomy(player.uid);
        if (!economyAndCosmetics || typeof economyAndCosmetics !== "object") {
          return null;
        }

        const hasTrustedCosmeticShape = ["dice_skin", "board_theme", "avatar", "effect"].every(
          (key) => typeof economyAndCosmetics[key] === "string" && economyAndCosmetics[key].length > 0,
        );
        if (!hasTrustedCosmeticShape) return null;

        return {
          uid: player.uid,
          equippedItems: buildTrustedEquippedItems(economyAndCosmetics),
        };
      } catch (error) {
        console.error(`Failed to refresh cosmetics before start-game for ${player.uid}:`, error);
        return null;
      }
    }),
  );

  for (let i = 0; i < candidates.length; i += 1) {
    const { player, previousEquippedItems } = candidates[i];
    const lookup = lookups[i];
    if (!lookup) continue;
    if (player.equippedItems !== previousEquippedItems) continue;
    player.equippedItems = lookup.equippedItems;
  }

  return players;
}

/**
 * Drops cosmetic slots whose value already equals the trusted state. Older
 * clients send all four slots, and an unchanged legacy slot that is absent from
 * `user_cosmetics` must not block an unrelated slot (for example, equipping an
 * effect) from being validated and applied. Unknown keys and changed values are
 * kept so the sanitizer still rejects them.
 */
function onlyChangedCosmeticSlots(
  payload: unknown,
  trusted: EquippedCosmetics,
): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (
      (COSMETIC_SLOTS as readonly string[]).includes(key) &&
      value === trusted[key as keyof EquippedCosmetics]
    ) {
      continue;
    }
    changed[key] = value;
  }
  return changed;
}

/**
 * Applies one `update-cosmetics` event to the in-room player state.
 *
 * Fail-closed rules:
 *   - a missing/invalid/unauthorized identity never mutates anything;
 *   - a failed or nontrustworthy economy lookup (including an older frontend
 *     response that does not include `ownedItems`) never mutates anything;
 *   - a malformed, unknown-key, wrong-category or unowned payload is refused
 *     and the player's existing equippedItems are left untouched.
 */
export async function resolveCosmeticsUpdate(
  input: ResolveCosmeticsInput,
): Promise<CosmeticsUpdateOutcome> {
  const { auth, players, equippedItems, fetchPlayerEconomy } = input;

  if (!auth || !auth.ok || typeof auth.uid !== "string" || auth.uid.length === 0) {
    return { ok: false, reason: "forbidden" };
  }
  const uid = auth.uid;
  const player = Array.isArray(players)
    ? players.find((p) => p && p.uid === uid)
    : undefined;
  if (!player) return { ok: false, reason: "forbidden" };

  let economyAndCosmetics: any;
  try {
    economyAndCosmetics = await fetchPlayerEconomy(uid);
  } catch {
    return { ok: false, reason: "economy-unavailable" };
  }

  // The ownership gate depends on `ownedItems`. If the trusted response does
  // not carry it (API error fallback, or an older frontend), fail closed rather
  // than mutating the room with an unvalidated or defaulted cosmetic set.
  if (!economyAndCosmetics || !Array.isArray(economyAndCosmetics.ownedItems)) {
    return { ok: false, reason: "economy-unavailable" };
  }

  const trusted = buildTrustedEquippedItems(economyAndCosmetics);

  if (equippedItems) {
    const owned = new Set(economyAndCosmetics.ownedItems || []);
    const sanitized = await sanitizeEquippedItems(
      onlyChangedCosmeticSlots(equippedItems, trusted),
      trusted,
      { validate: (_slot, value) => owned.has(value) },
    );
    if (!sanitized.ok || !sanitized.value) {
      return { ok: false, reason: "invalid" };
    }
    player.equippedItems = sanitized.value;
    return {
      ok: true,
      reason: "updated",
      updated: true,
      player,
      equippedItems: sanitized.value,
    };
  }

  player.equippedItems = trusted;
  return {
    ok: true,
    reason: "refreshed",
    updated: false,
    player,
    equippedItems: trusted,
  };
}
