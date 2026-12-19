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

  const trusted: EquippedCosmetics = {
    dice_skin: economyAndCosmetics.dice_skin || DEFAULT_COSMETIC,
    board_theme: economyAndCosmetics.board_theme || DEFAULT_COSMETIC,
    avatar: economyAndCosmetics.avatar || DEFAULT_COSMETIC,
    effect: economyAndCosmetics.effect || "default",
  };

  if (equippedItems) {
    const owned = new Set(economyAndCosmetics.ownedItems || []);
    const sanitized = await sanitizeEquippedItems(equippedItems, trusted, {
      validate: (_slot, value) => owned.has(value),
    });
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
