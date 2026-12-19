import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * M2a remediation — regression guards for every audited finding.
 *
 * Source-inspection only, ON PURPOSE: these assertions fail if a handler reverts
 * to reading identity (or a sender name) out of a client payload, which is the
 * exact class of bug the audit found. They do NOT and cannot prove runtime
 * behaviour; `roomAuthorization.test.ts` covers the real decision logic.
 */
const server = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');
const tradeController = readFileSync(new URL('../../controllers/tradeController.ts', import.meta.url), 'utf8');

const handlerBody = (source: string, event: string): string => {
  const start = source.search(new RegExp('socket\\s*\\.on\\(\\s*["\']' + event + '["\']'));
  if (start < 0) return '';
  const rest = source.slice(start + 1);
  const next = rest.search(/socket\s*\.on\(/);
  return next < 0 ? rest : rest.slice(0, next);
};

const body = (event: string) => handlerBody(server, event);

describe('C-1: join-room identity', () => {
  it('derives identity from the socket, never from the payload', () => {
    const b = body('join-room');
    expect(b).toContain('socket.data.uid');
    // The audited defect: a payload uid became the player identity.
    expect(b).not.toContain('p.uid === user.uid');
    expect(b).not.toContain('uid: user.uid');
    expect(b).not.toContain('fetchPlayerWins(user.uid)');
  });

  it('refuses a payload uid that does not match the authenticated user', () => {
    expect(body('join-room')).toMatch(/claimedUid !== joinerUid/);
    expect(body('join-room')).toMatch(/You can only join a room as yourself/);
  });

  it('resolves the display name from the database', () => {
    expect(body('join-room')).toContain('getUsernameByUid(joinerUid)');
  });

  it('refuses to displace a seat that is held by a live socket', () => {
    // Same takeover mechanism, different actor: a second tab/device of the same
    // user must not silently steal the seat from the connected one.
    const b = body('join-room');
    expect(b).toContain('const seatIsLive');
    expect(b).toContain('seatIsLive && existingPlayer.socketId !== socket.id');
  });
});

describe('H-3: show-card-effect', () => {
  it('requires player ownership and does not use a payload uid', () => {
    const b = body('show-card-effect');
    expect(b).toContain('authorizePlayerAction(socket.data.uid');
    expect(b).not.toMatch(/\(\{ roomName, uid \}\)/);
  });
});

describe('H-4: auctions', () => {
  it('start-auction requires membership, game status and validated inputs', () => {
    const b = body('start-auction');
    expect(b).toContain('authorizePlayerAction(socket.data.uid');
    expect(b).toMatch(/room\.status !== "in-game"/);
    expect(b).toContain('Object.prototype.hasOwnProperty.call(propertyRentData');
    expect(b).toMatch(/Number\.isFinite/);
    // Must not reference an identifier that does not exist in this module.
    expect(b).not.toContain('boardCells');
  });

  it('records who started the auction and restricts who may end it', () => {
    expect(body('start-auction')).toContain('startedBy: auth.uid');
    const end = body('end-auction');
    expect(end).toContain('isRoomHost');
    expect(end).toContain('auction.startedBy');
  });
});

describe('M-3: friend notification identity', () => {
  for (const event of ['friend-send-request', 'friend-accept-notify', 'friend-send-gift-notify']) {
    it(`${event} never trusts a payload fromUsername`, () => {
      const b = body(event);
      expect(b).not.toMatch(/\{\s*toUserId,\s*fromUsername/);
      expect(b).toContain('getUsernameByUid(fromUserId)');
    });
  }

  it('gift and accept notifications require an accepted friendship', () => {
    expect(body('friend-send-gift-notify')).toContain('areFriends(fromUserId, toUserId)');
    expect(body('friend-accept-notify')).toContain('areFriends(fromUserId, toUserId)');
  });
});

describe('M-4: voice-signal sender identity', () => {
  it('overrides fromUid with the authenticated sender', () => {
    const b = body('voice-signal');
    expect(b).toContain('fromUid: sender.uid');
    expect(b).not.toMatch(/fromUid: signal\.fromUid/);
    expect(b).toMatch(/signal\.fromUid !== sender\.uid/);
  });

  it('validates that sender and recipient are real players in the room', () => {
    const b = body('voice-signal');
    expect(b).toContain('p.uid === socket.data.uid');
    expect(b).toContain('targetUid');
    expect(b).toMatch(/VALID_SIGNAL_TYPES/);
  });
});

describe('M-5: trade and card-offer authorization', () => {
  it('decline-trade is checked in the trade controller (not the server file)', () => {
    // decline-trade lives in tradeController via registerTradeHandlers.
    expect(server).toContain('registerTradeHandlers(socket)');
  });

  it('sell-jail-card derives the seller from the socket', () => {
    const b = handlerBody(tradeController, 'sell-jail-card');
    expect(b).toContain('authorizePlayerAction(socket.data.uid');
    // The payload value is only ever the "claimed" uid handed to the helper.
    expect(b).toContain('fromUid: claimedFromUid');
    expect(b).toContain('const fromUid = auth.uid');
    // The seller lookup must use the verified uid, not the payload variable.
    expect(b).toContain('room.players.find((p) => p.uid === fromUid)');
  });

  it('only the addressee may accept or decline a card offer', () => {
    expect(handlerBody(tradeController, 'accept-jail-card-offer')).toMatch(/offer\.toUid !== socket\.data\.uid/);
    const decline = handlerBody(tradeController, 'decline-jail-card-offer');
    expect(decline).toMatch(/offer\.toUid !== uid && offer\.fromUid !== uid/);
  });
});

describe('M-6: voice message ownership', () => {
  it('binds a message to its owner and refuses foreign chunks', () => {
    const start = body('voice-message-start');
    expect(start).toContain('ownerUid: uid');
    expect(start).toContain('ownerSocketId: socket.id');
    expect(start).toContain('roomName');

    const chunk = body('voice-message-chunk');
    expect(chunk).toContain('message.ownerSocketId !== socket.id');
    expect(chunk).toContain('message.ownerUid !== socket.data.uid');
  });

  it('cleans up in-flight messages on disconnect', () => {
    const b = body('disconnect');
    expect(b).toContain('voiceMessageChunks');
    expect(b).toMatch(/ownerSocketId === socket\.id/);
  });
});

describe('L-1: presence privacy', () => {
  it('friend-get-online only discloses accepted friends', () => {
    const b = body('friend-get-online');
    expect(b).toContain('areFriends(uid, target)');
    expect(b).not.toMatch(/userIds\) \{\s*const statuses/);
  });

  it('areFriends fails closed on database errors', () => {
    const src = readFileSync(new URL('../adminRole.ts', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export async function areFriends'));
    expect(fn).toContain("status = 'accepted'");
    expect(fn).toContain('return false');
  });
});

describe('L-2: animation identity', () => {
  for (const event of ['animation-start', 'animation-complete']) {
    it(`${event} uses the authenticated player`, () => {
      const b = body(event);
      expect(b).toContain('authorizePlayerAction(socket.data.uid');
      expect(b).not.toMatch(/\(\{ roomName, uid \}\)/);
    });
  }
});

describe('L-4: host transfer', () => {
  it('leave-room and disconnect both transfer host', () => {
    expect(body('leave-room')).toContain('transferHostIfNeeded');
    expect(body('disconnect')).toContain('transferHostIfNeeded');
  });

  it('the transfer helper delegates eligibility to selectNextHost', () => {
    expect(server).toContain('selectNextHost(previousHostUid, room.players)');
  });

  it('there is no client-facing host-claim event', () => {
    expect(server).not.toMatch(/socket\.on\(\s*["'](claim-host|make-host|become-host|transfer-host)["']/);
  });
});

describe('I-1 / I-2: informational', () => {
  it('keysMatch is retained and documented as still required', () => {
    const src = readFileSync(new URL('../adminAuthorization.ts', import.meta.url), 'utf8');
    expect(src).toContain('export function keysMatch');
    expect(src).toContain('I-1');
    // And it really is used by the internal endpoint.
    const internal = readFileSync(new URL('../internalAuth.ts', import.meta.url), 'utf8');
    expect(internal).toContain('keysMatch(providedKey, configuredKey)');
  });

  it('the single-instance assumption is documented in code', () => {
    expect(server).toContain('I-2: SINGLE-INSTANCE ASSUMPTION');
  });
});
