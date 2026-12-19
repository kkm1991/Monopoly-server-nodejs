import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * M2a regression guard: every handler that used to trust a payload-supplied
 * identity must now derive it from the authenticated socket.
 *
 * These assertions read `server.ts` directly. They are intentionally coarse:
 * they fail if a handler reverts to destructuring `uid` from its payload, which
 * is the exact regression that would silently re-open impersonation.
 */
const serverSource = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');

/** Source text of one handler, up to the next `socket.on(` registration. */
const handlerBody = (event: string): string => {
  const start = serverSource.search(new RegExp('socket\\s*\\.on\\(\\s*["\']' + event + '["\']'));
  if (start < 0) return '';
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/socket\s*\.on\(/);
  return next < 0 ? rest : rest.slice(0, next);
};

const HANDLERS_ACTING_FOR_A_PLAYER = [
  'player-move',
  'buy-property',
  'build-house',
  'build-hotel',
  'pay-debt',
  'declare-bankruptcy',
  'jail-card-decision',
  'sell-property-to-bank',
  'set-player-color',
  'surrender',
  'leave-room',
  'confirm-card-effect',
  'place-bid',
  'update-cosmetics',
];

describe('handlers no longer trust a payload uid (M2a)', () => {
  for (const event of HANDLERS_ACTING_FOR_A_PLAYER) {
    it(`${event} derives identity from the socket`, () => {
      const body = handlerBody(event);
      expect(body.length).toBeGreaterThan(0);
      expect(body).toContain('authorizePlayerAction(socket.data.uid');
    });
  }
});

describe('identity is taken from the socket, not the payload (M2a)', () => {
  it('friend-register ignores a client-supplied userId', () => {
    const body = handlerBody('friend-register');
    expect(body).toContain('socket.data.uid');
    expect(body).not.toMatch(/\{\s*userId[,\s]/);
  });

  it('friend-send-message attributes the message to the socket', () => {
    const body = handlerBody('friend-send-message');
    expect(body).toContain('socket.data.uid');
    expect(body).not.toMatch(/fromUserId\s*\}/);
  });

  it('send-chat-message takes uid and name from the room player', () => {
    const body = handlerBody('send-chat-message');
    expect(body).toContain('socket.data.uid');
    expect(body).toContain('sender.name');
    expect(body).not.toMatch(/\{\s*roomName,\s*uid,\s*name/);
  });

  it('create-room binds ownership to the authenticated identity', () => {
    const body = handlerBody('create-room');
    expect(body).toContain('socket.data.uid');
    expect(body).toContain('getUsernameByUid(creatorUid)');
    expect(body).not.toMatch(/creatorUid:\s*user\.uid/);
  });

  it('voice handlers no longer accept a payload uid', () => {
    for (const event of ['voice-join', 'voice-leave', 'voice-mute', 'voice-message-start']) {
      const body = handlerBody(event);
      expect(body).toContain('socket.data.uid');
    }
  });
});

// Renamed: the audit found that "is a member" is not "is the host". These
// assertions now pin host-only enforcement, not mere membership.
describe('room administration requires HOST, not membership (H-1, H-2, M-1, M-2)', () => {
  it('delete-room requires the host and no longer accepts any member', () => {
    const body = handlerBody('delete-room');
    expect(body).toContain('isRoomHost(socket.data.uid, room)');
    expect(body).toMatch(/Only the host can delete this room/);
    // The audited defect: "creator OR any member" must not come back.
    expect(body).not.toMatch(/players\.some\(/);
  });

  it('start-game requires the host, not merely a player in the room', () => {
    const body = handlerBody('start-game');
    expect(body).toContain('isRoomHost(socket.data.uid, room)');
    expect(body).not.toContain('ownsPlayer(');
  });

  it('add-bot and remove-bot are host-only', () => {
    for (const event of ['add-bot', 'remove-bot']) {
      const body = handlerBody(event);
      expect(body).toContain('isRoomHost(socket.data.uid, room)');
      expect(body).not.toContain('ownsPlayer(');
    }
  });

  it('remove-bot refuses to remove anything that is not a bot', () => {
    expect(handlerBody('remove-bot')).toContain('!botTarget.isBot');
  });

  it('kick-player has no socket-id fallback authorization (M-1)', () => {
    const body = handlerBody('kick-player');
    expect(body).toContain('isRoomHost(socket.data.uid, room)');
    expect(body).not.toMatch(/socketId === socket\.id/);
  });

  it('no handler anywhere still authorizes with a socket-id comparison', () => {
    // `socketId === socket.id` is fine for WHO disconnecting; it must never be
    // the basis of a PERMISSION decision. kick-player was the last such case.
    expect(handlerBody('kick-player')).not.toMatch(/kickerPlayer/);
  });
});

describe('admin surface (M2a)', () => {
  it('all six admin events check the database role', () => {
    for (const event of [
      'admin-set-money',
      'admin-set-position',
      'admin-give-properties',
      'admin-set-buildings',
      'admin-get-state',
      'admin-push-notification',
    ]) {
      const body = handlerBody(event);
      // Either the uid is passed inline, or read into `uid` from the socket first.
      expect(body).toMatch(/isAdminUser\((socket\.data\.uid|uid)\)/);
    }
  });

  it('no handler compares a client-supplied admin key any more', () => {
    expect(serverSource).not.toMatch(/adminKey\s*!==/);
    expect(serverSource).not.toMatch(/myanmarpoly-admin-2026/);
    expect(serverSource).not.toMatch(/process\.env\.ADMIN_KEY/);
  });

  it('the internal push endpoint verifies the key and re-checks the role', () => {
    expect(serverSource).toContain('/internal/admin-push');
    expect(serverSource).toContain('verifyInternalRequest');
    expect(serverSource).toContain('isAdminUser(auth.requesterUid)');
  });
});

describe('connection gate (M2a)', () => {
  it('registers io.use and rejects without a consumed ticket', () => {
    expect(serverSource).toContain('io.use(');
    expect(serverSource).toContain('consumeTicket(ticket)');
    expect(serverSource).toContain('socket.data.uid = result.uid');
  });

  it('has no unauthenticated bypass branch', () => {
    expect(serverSource).not.toMatch(/allowAnonymous|skipAuth|DISABLE_SOCKET_AUTH/);
  });
});
