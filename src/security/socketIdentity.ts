/**
 * Per-event identity enforcement (M2a).
 *
 * A socket ticket proves who opened the connection, but handlers still received
 * a `uid` in their payload and used it to find "their" player. That value was
 * never verified, so any connected client could act as any player in the room.
 *
 * These helpers answer the only question that matters for a game action:
 * "does the authenticated user own the player named in this request?"
 */

/**
 * A single shape rather than a discriminated union: this project compiles with
 * `strictNullChecks: false`, where discriminant narrowing does not apply.
 */
export interface IdentityCheck {
  ok: boolean;
  /** Present only when `ok` is true. */
  uid?: string;
  /** Present only when `ok` is false. */
  reason?: 'unauthenticated' | 'forbidden';
}

interface OwnedPlayer {
  uid: string;
  isBot?: boolean;
}

/**
 * Confirms the authenticated socket may act for `claimedUid`.
 *
 * When `claimedUid` is omitted the authenticated uid is used directly, so
 * handlers can keep their existing payload shape without trusting it.
 */
export function authorizePlayerAction(
  socketUid: string | undefined,
  players: OwnedPlayer[] | undefined,
  claimedUid: unknown,
): IdentityCheck {
  if (typeof socketUid !== 'string' || socketUid.length === 0) {
    return { ok: false, reason: 'unauthenticated' };
  }

  if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socketUid) {
    // The caller named somebody else's player.
    return { ok: false, reason: 'forbidden' };
  }

  const own = Array.isArray(players) ? players.find((p) => p && p.uid === socketUid) : undefined;
  if (!own) return { ok: false, reason: 'forbidden' };

  return { ok: true, uid: socketUid };
}

/** True when the socket's authenticated user owns the player in the room. */
export function ownsPlayer(socketUid: string | undefined, players: OwnedPlayer[] | undefined): boolean {
  if (typeof socketUid !== 'string' || socketUid.length === 0) return false;
  return Array.isArray(players) && players.some((p) => p && p.uid === socketUid);
}

/**
 * Room administration — ownership, not membership.
 *
 * `ownsPlayer` above answers "are you a player in this room?". That is the wrong
 * question for destructive room operations: a member is not an owner. Before
 * this helper, `delete-room` accepted any member and `start-game` accepted any
 * member, so an ordinary participant could destroy or force-start an active
 * room.
 */
export interface RoomWithOwner {
  creatorUid?: string;
  players?: OwnedPlayer[];
}

/**
 * True only when `socketUid` is the room's current host.
 *
 * Host is `creatorUid`, which `create-room` binds to the authenticated identity
 * and host transfer reassigns. There is deliberately no socket-id fallback and
 * no "first player" heuristic: either you are the host or you are not.
 */
export function isRoomHost(socketUid: string | undefined, room: RoomWithOwner | undefined): boolean {
  if (typeof socketUid !== 'string' || socketUid.length === 0) return false;
  if (!room || typeof room.creatorUid !== 'string') return false;
  return room.creatorUid === socketUid;
}

/**
 * Chooses a new host after the previous one left.
 *
 * Only a remaining human player who is still connected can be promoted — a bot
 * (`socketId === 'bot'`) or a disconnected player must never become host, or the
 * room would be permanently unadministrable. Preferring a connected
 * non-surrendered player keeps an in-progress game manageable.
 */
export function selectNextHost(
  previousHostUid: string | undefined,
  players: Array<OwnedPlayer & { socketId?: string; disconnected?: boolean; surrendered?: boolean; bankrupt?: boolean }> | undefined,
): string | null {
  if (!Array.isArray(players) || players.length === 0) return null;

  const eligible = players.filter(
    (p) =>
      p &&
      typeof p.uid === 'string' &&
      p.uid.length > 0 &&
      p.uid !== previousHostUid &&
      !p.isBot && // bots never hold authority
      p.socketId !== 'bot' &&
      p.socketId !== '' &&
      p.socketId !== undefined &&
      !p.disconnected &&
      !p.surrendered &&
      !p.bankrupt,
  );

  return eligible.length > 0 ? eligible[0].uid : null;
}
