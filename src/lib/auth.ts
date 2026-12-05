import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cookies } from 'next/headers';
import { dbQuery, type DbClient } from './db';

const COOKIE_PREFIX = 'ipl_sim_room_';

function getSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  const g = globalThis as unknown as { __iplSimDevSecret?: string };
  if (!g.__iplSimDevSecret) {
    if (process.env.NODE_ENV === 'test') {
      g.__iplSimDevSecret = crypto.randomBytes(32).toString('hex');
    } else {
      const dataDir = path.resolve(process.cwd(), '.data');
      const secretFile = path.join(dataDir, '.session_secret');
      try {
        if (fs.existsSync(secretFile)) {
          g.__iplSimDevSecret = fs.readFileSync(secretFile, 'utf-8').trim();
        } else {
          fs.mkdirSync(dataDir, { recursive: true });
          const generated = crypto.randomBytes(32).toString('hex');
          fs.writeFileSync(secretFile, generated, 'utf-8');
          g.__iplSimDevSecret = generated;
        }
      } catch {
        const seedMaterial =
          process.env.SUPABASE_SERVICE_ROLE_KEY ||
          process.env.DATABASE_URL ||
          process.env.POSTGRES_URL;
        g.__iplSimDevSecret = seedMaterial
          ? crypto.createHash('sha256').update(`ipl-sim:${seedMaterial}`).digest('hex')
          : crypto.randomBytes(32).toString('hex');
      }
    }
  }
  return g.__iplSimDevSecret;
}

export function hashToken(token: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(token)
    .digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function getRoomCookieName(roomCode: string): string {
  return `${COOKIE_PREFIX}${roomCode.toUpperCase()}`;
}

export function isHttpsRequest(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim().toLowerCase() === 'https';
  return request.url.startsWith('https://');
}

export async function setParticipantCookie(
  roomCode: string,
  rawToken: string,
  secure = false
): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(getRoomCookieName(roomCode), rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 60 * 60 * 12, // 12 hours max for active temporary room session
  });
}

export async function clearParticipantCookie(roomCode: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(getRoomCookieName(roomCode));
}

export async function getRawTokenFromRequest(
  request: Request,
  roomCode: string
): Promise<string | null> {
  const headerToken = request.headers.get('x-room-token');
  if (headerToken) return headerToken;

  const cookieHeader = request.headers.get('cookie') ?? '';
  const targetName = `${getRoomCookieName(roomCode)}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(targetName)) {
      return decodeURIComponent(trimmed.slice(targetName.length));
    }
  }

  try {
    const cookieStore = await cookies();
    return cookieStore.get(getRoomCookieName(roomCode))?.value ?? null;
  } catch {
    return null;
  }
}

export interface AuthenticatedParticipant {
  participantId: string;
  roomId: string;
  roomCode: string;
  displayName: string;
  isAdmin: boolean;
  claimedTeamId: string | null;
}

export async function requireParticipant(
  request: Request,
  roomCode: string,
  client?: DbClient
): Promise<AuthenticatedParticipant | null> {
  const rawToken = await getRawTokenFromRequest(request, roomCode);
  if (!rawToken) return null;

  const tokenHash = hashToken(rawToken);
  const queryFn = client ? client.query.bind(client) : dbQuery;

  const res = await queryFn<{
    participant_id: string;
    room_id: string;
    room_code: string;
    display_name: string;
    is_admin: boolean;
    claimed_team_id: string | null;
  }>(
    `SELECT
       rp.id AS participant_id,
       rp.room_id,
       r.room_code,
       rp.display_name,
       rp.is_admin,
       rt.id AS claimed_team_id
     FROM room_participants rp
     JOIN rooms r ON r.id = rp.room_id
     LEFT JOIN room_teams rt ON rt.owner_participant_id = rp.id
     WHERE r.room_code = $1 AND rp.session_token_hash = $2`,
    [roomCode.toUpperCase(), tokenHash]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    participantId: row.participant_id,
    roomId: row.room_id,
    roomCode: row.room_code,
    displayName: row.display_name,
    isAdmin: row.is_admin,
    claimedTeamId: row.claimed_team_id,
  };
}
