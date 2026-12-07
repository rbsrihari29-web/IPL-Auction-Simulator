import crypto from 'node:crypto';
import { getRuleProfile, type AuctionFormat } from '@/config/auction-rules';
import { getFranchisesForYear } from '@/data/historical-franchises';
import {
  assignAiPersonality,
  decideAiRtmAsk,
  decideAiRtmCounterBid,
  decideAiRtmFinalMatch,
  pickBestAiEarlyEndPlayer,
  pickNextAiBidder,
  resolveAiOnlyLot,
  selectAiRetentions,
} from '@/lib/ai-engine';
import { generateSessionToken, hashToken } from '@/lib/auth';
import { dbQuery, runInTransaction, type DbClient } from '@/lib/db';
import { ensureHistoricalDataSeeded } from '@/lib/historical-seed';
import { broadcastRoomUpdate } from '@/lib/realtime';
import {
  checkRtmEligibilityForLot,
  getNextLegalBidLakhs,
  isValidManualCounterBid,
  sortPoolByOfficialIplOrder,
  validateAndComputeRetentions,
  validateTeamPurchaseEligibility,
} from '@/lib/rules-engine';
import type {
  AiPersonality,
  AuctionPhase,
  ParticipantDTO,
  PlayerRole,
  PreviousSquadEligiblePlayerDTO,
  RoomPlayerDTO,
  RoomSnapshot,
  RoomStatus,
  RoomTeamDTO,
  SavedHistoryRecord,
  SquadPlayerDTO,
} from '@/types/auction';

export class AuctionServiceError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export function validateDisplayName(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2 || cleaned.length > 24) {
    throw new AuctionServiceError('Display name must be between 2 and 24 characters.');
  }
  return cleaned;
}

interface RoomRow {
  id: string;
  room_code: string;
  season_year: number;
  format: AuctionFormat;
  bid_timer_seconds: 5 | 10 | 15;
  rtm_timer_seconds: number;
  status: RoomStatus;
  auction_phase: AuctionPhase;
  is_paused: boolean;
  is_saved: boolean;
  lot_version: number;
  current_lot_index: number;
  current_pool_entry_id: string | null;
  current_bid_lakhs: number | null;
  current_bidder_team_id: string | null;
  rtm_eligible_team_id: string | null;
  rtm_counter_bid_lakhs: number | null;
  phase_started_at: string | Date | null;
  phase_expires_at: string | Date | null;
  remaining_ms_on_pause: number | null;
  admin_participant_id: string | null;
  db_now_ms?: number | string;
}

const ROOM_SELECT_WITH_NOW =
  'SELECT *, (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::double precision AS db_now_ms FROM rooms';

function getRoomDbNowMs(room: RoomRow): number {
  const n = room.db_now_ms !== undefined ? Number(room.db_now_ms) : NaN;
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function toMs(val: string | Date | null | undefined): number | null {
  if (!val) return null;
  if (val instanceof Date) return val.getTime();
  const parsed = Date.parse(val);
  return Number.isNaN(parsed) ? null : parsed;
}

export async function cleanupExpiredRooms(): Promise<number> {
  await ensureHistoricalDataSeeded();
  const res = await dbQuery<{ id: string }>(
    `DELETE FROM rooms
     WHERE is_saved = FALSE
       AND (expires_at < NOW() OR last_activity_at < NOW() - INTERVAL '90 minutes')
     RETURNING id`
  );
  return res.rowCount;
}

const globalSeasonNotes = globalThis as unknown as {
  __iplSeasonNoteCache?: Map<number, string | null>;
};

function getSeasonNoteCache(): Map<number, string | null> {
  if (!globalSeasonNotes.__iplSeasonNoteCache) {
    globalSeasonNotes.__iplSeasonNoteCache = new Map();
  }
  return globalSeasonNotes.__iplSeasonNoteCache;
}

type QueryExecutor = <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => Promise<{ rows: T[]; rowCount: number }>;

async function loadRoomSnapshotWithExecutor(
  exec: QueryExecutor,
  room: RoomRow,
  participantId: string,
  parallel: boolean
): Promise<RoomSnapshot> {
  const roomId = room.id;
  const noteCache = getSeasonNoteCache();
  let seasonNote: string | null | undefined = noteCache.get(room.season_year);

  const loadSeasonNote = async (): Promise<string | null> => {
    if (seasonNote !== undefined) return seasonNote;
    const seasonRes = await exec<{ pool_coverage_status: string; notes: string | null }>(
      'SELECT pool_coverage_status, notes FROM historical_seasons WHERE season_year = $1',
      [room.season_year]
    );
    const note = seasonRes.rows[0]?.notes ?? null;
    if (seasonRes.rows.length > 0) {
      noteCache.set(room.season_year, note);
    }
    return note;
  };

  type PartRow = {
    id: string;
    display_name: string;
    is_admin: boolean;
    is_ready: boolean;
    is_connected: boolean;
  };
  type TeamRow = {
    id: string;
    franchise_id: string;
    display_name: string;
    short_code: string;
    accent_hex: string;
    owner_participant_id: string | null;
    is_ai: boolean;
    ai_personality: AiPersonality | null;
    starting_purse_lakhs: number;
    remaining_purse_lakhs: number;
    spent_lakhs: number;
    squad_count: number;
    overseas_count: number;
    rtm_cards_total: number;
    rtm_cards_remaining: number;
    retentions_locked: boolean;
  };
  type SquadRow = {
    id: string;
    team_id: string;
    player_id: string;
    full_name: string;
    nationality: string;
    is_overseas: boolean;
    primary_role: PlayerRole;
    is_capped: boolean;
    price_lakhs: number;
    acquired_via: 'RETENTION' | 'AUCTION' | 'RTM' | 'AI_FILL';
  };
  type QueuePlayerRow = {
    id: string;
    pool_entry_id: string;
    player_id: string;
    full_name: string;
    nationality: string;
    is_overseas: boolean;
    primary_role: PlayerRole;
    base_price_lakhs: number;
    is_capped: boolean;
    is_marquee: boolean;
    auction_set: string | null;
    previous_franchise_id: string | null;
    queue_order: number;
    status: 'AVAILABLE' | 'CURRENT' | 'SOLD' | 'UNSOLD' | 'RETAINED';
    sold_to_team_id: string | null;
    sold_price_lakhs: number | null;
    acquired_via: string | null;
  };

  const qPart = () =>
    exec<PartRow>(
      'SELECT id, display_name, is_admin, is_ready, is_connected FROM room_participants WHERE room_id = $1 ORDER BY created_at ASC',
      [roomId]
    );
  const qTeam = () =>
    exec<TeamRow>('SELECT * FROM room_teams WHERE room_id = $1 ORDER BY display_name ASC', [
      roomId,
    ]);
  const qSquad = () =>
    exec<SquadRow>(
      'SELECT * FROM team_squad_players WHERE room_id = $1 ORDER BY acquired_at ASC',
      [roomId]
    );
  const qPlayers = () =>
    exec<QueuePlayerRow>(
      'SELECT * FROM room_players WHERE room_id = $1 ORDER BY queue_order ASC',
      [roomId]
    );
  const qSkips = () =>
    exec<{ team_id: string }>(
      'SELECT team_id FROM room_lot_skips WHERE room_id = $1 AND lot_index = $2',
      [roomId, room.current_lot_index]
    );

  let resolvedNote: string | null;
  let partRes: { rows: PartRow[] };
  let teamRes: { rows: TeamRow[] };
  let squadRes: { rows: SquadRow[] };
  let playersRes: { rows: QueuePlayerRow[] };
  let skipRes: { rows: { team_id: string }[] };

  if (parallel) {
    [resolvedNote, partRes, teamRes, squadRes, playersRes, skipRes] = await Promise.all([
      loadSeasonNote(),
      qPart(),
      qTeam(),
      qSquad(),
      qPlayers(),
      qSkips(),
    ]);
  } else {
    resolvedNote = await loadSeasonNote();
    partRes = await qPart();
    teamRes = await qTeam();
    squadRes = await qSquad();
    playersRes = await qPlayers();
    skipRes = await qSkips();
  }

  const squadByTeam = new Map<string, SquadPlayerDTO[]>();
  for (const s of squadRes.rows) {
    const arr = squadByTeam.get(s.team_id) ?? [];
    arr.push({
      id: s.id,
      playerId: s.player_id,
      fullName: s.full_name,
      nationality: s.nationality,
      isOverseas: s.is_overseas,
      primaryRole: s.primary_role,
      isCapped: s.is_capped,
      priceLakhs: s.price_lakhs,
      acquiredVia: s.acquired_via,
    });
    squadByTeam.set(s.team_id, arr);
  }

  const partNameById = new Map(partRes.rows.map((p) => [p.id, p.display_name]));
  const claimedTeamByPart = new Map<string, string>();
  const teamCodeById = new Map<string, string>();
  const franchiseCodeByFranchiseId = new Map<string, string>();

  const teams: RoomTeamDTO[] = teamRes.rows.map((t) => {
    if (t.owner_participant_id) {
      claimedTeamByPart.set(t.owner_participant_id, t.id);
    }
    teamCodeById.set(t.id, t.short_code);
    franchiseCodeByFranchiseId.set(t.franchise_id, t.short_code);
    return {
      id: t.id,
      franchiseId: t.franchise_id,
      displayName: t.display_name,
      shortCode: t.short_code,
      accentHex: t.accent_hex,
      ownerParticipantId: t.owner_participant_id,
      ownerName: t.owner_participant_id
        ? partNameById.get(t.owner_participant_id) ?? 'Human'
        : `Computer (${(t.ai_personality ?? 'BALANCED').toLowerCase()})`,
      isAi: t.is_ai,
      aiPersonality: t.ai_personality,
      startingPurseLakhs: t.starting_purse_lakhs,
      remainingPurseLakhs: t.remaining_purse_lakhs,
      spentLakhs: t.spent_lakhs,
      squadCount: t.squad_count,
      overseasCount: t.overseas_count,
      rtmCardsTotal: t.rtm_cards_total,
      rtmCardsRemaining: t.rtm_cards_remaining,
      retentionsLocked: t.retentions_locked,
      squad: squadByTeam.get(t.id) ?? [],
    };
  });

  const participants: ParticipantDTO[] = partRes.rows.map((p) => ({
    id: p.id,
    displayName: p.display_name,
    isAdmin: p.is_admin,
    isReady: p.is_ready,
    isConnected: p.is_connected,
    claimedTeamId: claimedTeamByPart.get(p.id) ?? null,
  }));

  const mePart = participants.find((p) => p.id === participantId);
  if (!mePart) {
    throw new AuctionServiceError('Unauthorized participant.', 401);
  }

  const queue: RoomPlayerDTO[] = playersRes.rows.map((p) => ({
    id: p.id,
    poolEntryId: p.pool_entry_id,
    playerId: p.player_id,
    fullName: p.full_name,
    nationality: p.nationality,
    isOverseas: p.is_overseas,
    primaryRole: p.primary_role,
    basePriceLakhs: p.base_price_lakhs,
    isCapped: p.is_capped,
    isMarquee: p.is_marquee,
    auctionSet: p.auction_set ?? null,
    previousFranchiseId: p.previous_franchise_id,
    previousFranchiseCode: p.previous_franchise_id
      ? franchiseCodeByFranchiseId.get(p.previous_franchise_id) ?? p.previous_franchise_id
      : null,
    queueOrder: p.queue_order,
    status: p.status,
    soldToTeamId: p.sold_to_team_id,
    soldToTeamCode: p.sold_to_team_id ? teamCodeById.get(p.sold_to_team_id) ?? null : null,
    soldPriceLakhs: p.sold_price_lakhs,
    acquiredVia: p.acquired_via,
  }));

  const currentPlayer = queue.find((q) => q.status === 'CURRENT') ?? null;

  // Eligible retentions for my claimed franchise (during LOBBY or RETENTION)
  let myEligibleRetentions: PreviousSquadEligiblePlayerDTO[] = [];
  let mySelectedRetentionIds: string[] = [];
  const myTeam = teams.find((t) => t.id === mePart.claimedTeamId);
  if (myTeam && (room.status === 'LOBBY' || room.status === 'RETENTION')) {
    type PrevRow = {
      player_id: string;
      full_name: string;
      nationality: string;
      is_overseas: boolean;
      primary_role: PlayerRole;
      is_capped: boolean;
      contract_salary_lakhs: number;
      salary_status: 'verified' | 'reported' | 'estimated';
    };
    const qPrev = () =>
      exec<PrevRow>(
        `SELECT
           ps.player_id,
           hp.full_name,
           hp.nationality,
           hp.is_overseas,
           hp.primary_role,
           ps.is_capped,
           ps.contract_salary_lakhs,
           ps.salary_status
         FROM previous_season_squads ps
         JOIN historical_players hp ON hp.id = ps.player_id
         WHERE ps.auction_year = $1 AND ps.franchise_id = $2
         ORDER BY ps.contract_salary_lakhs DESC, hp.full_name ASC`,
        [room.season_year, myTeam.franchiseId]
      );
    const qSel = () =>
      exec<{ player_id: string }>(
        `SELECT player_id
         FROM room_retentions
         WHERE room_id = $1 AND team_id = $2
         ORDER BY retention_slot ASC NULLS LAST, created_at ASC`,
        [roomId, myTeam.id]
      );

    const [prevRes, selRes] = parallel
      ? await Promise.all([qPrev(), qSel()])
      : [await qPrev(), await qSel()];

    myEligibleRetentions = prevRes.rows.map((r) => ({
      playerId: r.player_id,
      fullName: r.full_name,
      nationality: r.nationality,
      isOverseas: r.is_overseas,
      primaryRole: r.primary_role,
      isCapped: r.is_capped,
      contractSalaryLakhs: r.contract_salary_lakhs,
      salaryStatus: r.salary_status,
    }));
    mySelectedRetentionIds = selRes.rows.map((r) => r.player_id);
  }

  const nextLegalBidLakhs =
    currentPlayer && room.auction_phase === 'BIDDING'
      ? getNextLegalBidLakhs(room.current_bid_lakhs, currentPlayer.basePriceLakhs, room.format)
      : null;

  return {
    serverNowMs: getRoomDbNowMs(room),
    room: {
      id: room.id,
      roomCode: room.room_code,
      seasonYear: room.season_year,
      format: room.format,
      bidTimerSeconds: room.bid_timer_seconds,
      rtmTimerSeconds: room.rtm_timer_seconds,
      status: room.status,
      auctionPhase: room.auction_phase,
      isPaused: room.is_paused,
      isSaved: room.is_saved,
      lotVersion: room.lot_version,
      currentLotIndex: room.current_lot_index,
      currentBidLakhs: room.current_bid_lakhs,
      nextLegalBidLakhs,
      currentBidderTeamId: room.current_bidder_team_id,
      rtmEligibleTeamId: room.rtm_eligible_team_id,
      rtmCounterBidLakhs: room.rtm_counter_bid_lakhs,
      phaseStartedAtMs: toMs(room.phase_started_at),
      phaseExpiresAtMs: toMs(room.phase_expires_at),
      remainingMsOnPause: room.remaining_ms_on_pause,
      poolCoverageNote: resolvedNote,
    },
    me: {
      participantId: mePart.id,
      displayName: mePart.displayName,
      isAdmin: mePart.isAdmin,
      claimedTeamId: mePart.claimedTeamId,
    },
    participants,
    teams,
    currentPlayer,
    queue,
    skippedTeamIds: skipRes.rows.map((s) => s.team_id),
    myEligibleRetentions,
    mySelectedRetentionIds,
  };
}

async function buildRoomSnapshotTx(
  client: DbClient,
  roomId: string,
  participantId: string
): Promise<RoomSnapshot> {
  const roomRes = await client.query<RoomRow>(`${ROOM_SELECT_WITH_NOW} WHERE id = $1`, [roomId]);
  if (roomRes.rows.length === 0) {
    throw new AuctionServiceError('Auction room not found or has closed.', 404);
  }
  return loadRoomSnapshotWithExecutor(
    (sql, params) => client.query(sql, params),
    roomRes.rows[0],
    participantId,
    false
  );
}

/**
 * Re-anchor phase_started_at / phase_expires_at right before transaction COMMIT using
 * Postgres clock_timestamp(), so SQL round-trips inside the transaction do not eat
 * seconds off the visible 5s/10s/15s countdown timer.
 */
async function anchorFreshTimerOnSnapshotTx(
  client: DbClient,
  snapshot: RoomSnapshot,
  durationMs?: number
): Promise<RoomSnapshot> {
  if (
    snapshot.room.status !== 'ACTIVE' ||
    snapshot.room.isPaused ||
    snapshot.room.phaseExpiresAtMs === null
  ) {
    return snapshot;
  }

  const targetDurationMs =
    durationMs ??
    (snapshot.room.auctionPhase === 'BIDDING'
      ? snapshot.room.bidTimerSeconds * 1000
      : snapshot.room.rtmTimerSeconds * 1000);

  const clampedMs = Math.max(1000, Math.round(targetDurationMs));
  const res = await client.query<{
    started_ms: number | string;
    expires_ms: number | string;
    db_now_ms: number | string;
  }>(
    `UPDATE rooms
     SET phase_started_at = clock_timestamp(),
         phase_expires_at = clock_timestamp() + ($1::bigint * INTERVAL '1 millisecond')
     WHERE id = $2
     RETURNING
       (EXTRACT(EPOCH FROM phase_started_at) * 1000)::double precision AS started_ms,
       (EXTRACT(EPOCH FROM phase_expires_at) * 1000)::double precision AS expires_ms,
       (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::double precision AS db_now_ms`,
    [clampedMs, snapshot.room.id]
  );

  if (res.rows.length > 0) {
    const row = res.rows[0];
    snapshot.room.phaseStartedAtMs = Number(row.started_ms);
    snapshot.room.phaseExpiresAtMs = Number(row.expires_ms);
    snapshot.serverNowMs = Number(row.db_now_ms);
  }
  return snapshot;
}

export async function getRoomSnapshot(
  roomCode: string,
  participantId: string
): Promise<RoomSnapshot> {
  const res = await dbQuery<RoomRow>(
    `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1`,
    [roomCode.toUpperCase()]
  );
  if (res.rows.length === 0) {
    throw new AuctionServiceError('Room not found or has closed.', 404);
  }
  return loadRoomSnapshotWithExecutor(dbQuery, res.rows[0], participantId, true);
}

export async function createRoom(params: {
  displayName: string;
  seasonYear: number;
  format: AuctionFormat;
  bidTimerSeconds: 5 | 10 | 15;
}): Promise<{ roomCode: string; rawToken: string; snapshot: RoomSnapshot }> {
  await ensureHistoricalDataSeeded();
  await cleanupExpiredRooms();

  const displayName = validateDisplayName(params.displayName);
  if (params.seasonYear < 2008 || params.seasonYear > 2026) {
    throw new AuctionServiceError('Season year must be between 2008 and 2026.');
  }
  if (params.format !== 'MINI' && params.format !== 'MEGA') {
    throw new AuctionServiceError('Invalid auction format.');
  }
  if (![5, 10, 15].includes(params.bidTimerSeconds)) {
    throw new AuctionServiceError('Bid timer must be 5, 10, or 15 seconds.');
  }

  const profile = getRuleProfile(params.format);
  const franchises = getFranchisesForYear(params.seasonYear);
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);

  const result = await runInTransaction(async (client) => {
    let roomCode = generateRoomCode();
    for (let attempt = 0; attempt < 10; attempt++) {
      const exists = await client.query('SELECT 1 FROM rooms WHERE room_code = $1', [roomCode]);
      if (exists.rows.length === 0) break;
      roomCode = generateRoomCode();
    }

    const roomInsert = await client.query<{ id: string }>(
      `INSERT INTO rooms (
         room_code, season_year, format, bid_timer_seconds, rtm_timer_seconds,
         status, auction_phase
       )
       VALUES ($1, $2, $3, $4, $5, 'LOBBY', 'NONE')
       RETURNING id`,
      [
        roomCode,
        params.seasonYear,
        params.format,
        params.bidTimerSeconds,
        profile.rtm.defaultDecisionTimerSeconds,
      ]
    );
    const roomId = roomInsert.rows[0].id;

    const partInsert = await client.query<{ id: string }>(
      `INSERT INTO room_participants (room_id, display_name, session_token_hash, is_admin, is_ready)
       VALUES ($1, $2, $3, TRUE, TRUE)
       RETURNING id`,
      [roomId, displayName, tokenHash]
    );
    const participantId = partInsert.rows[0].id;

    await client.query('UPDATE rooms SET admin_participant_id = $1 WHERE id = $2', [
      participantId,
      roomId,
    ]);

    for (let i = 0; i < franchises.length; i++) {
      const f = franchises[i];
      await client.query(
        `INSERT INTO room_teams (
           room_id, franchise_id, display_name, short_code, accent_hex,
           is_ai, ai_personality, starting_purse_lakhs, remaining_purse_lakhs
         )
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $7)`,
        [
          roomId,
          f.franchiseId,
          f.displayName,
          f.shortCode,
          f.accentHex,
          assignAiPersonality(i),
          profile.startingPurseLakhs,
        ]
      );
    }

    const snapshot = await buildRoomSnapshotTx(client, roomId, participantId);
    return { roomCode, rawToken, snapshot };
  });

  return result;
}

export async function joinRoom(params: {
  roomCode: string;
  displayName: string;
}): Promise<{ roomCode: string; rawToken: string; snapshot: RoomSnapshot }> {
  await ensureHistoricalDataSeeded();
  const code = params.roomCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    throw new AuctionServiceError('Invalid room code format.');
  }
  const displayName = validateDisplayName(params.displayName);
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);

  const result = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) {
      throw new AuctionServiceError('Room not found or expired.', 404);
    }
    const room = roomRes.rows[0];
    if (room.status !== 'LOBBY') {
      throw new AuctionServiceError(
        'This auction has already started. Late joining and spectator mode are disabled.',
        403
      );
    }

    const counts = await client.query<{ total_teams: string; joined_parts: string }>(
      `SELECT
         (SELECT COUNT(*) FROM room_teams WHERE room_id = $1) AS total_teams,
         (SELECT COUNT(*) FROM room_participants WHERE room_id = $1) AS joined_parts`,
      [room.id]
    );
    if (Number(counts.rows[0].joined_parts) >= Number(counts.rows[0].total_teams)) {
      throw new AuctionServiceError('Room is full: all franchises are taken or reserved.');
    }

    const dupName = await client.query(
      'SELECT 1 FROM room_participants WHERE room_id = $1 AND LOWER(display_name) = LOWER($2)',
      [room.id, displayName]
    );
    if (dupName.rows.length > 0) {
      throw new AuctionServiceError('That display name is already taken in this room.');
    }

    const partInsert = await client.query<{ id: string }>(
      `INSERT INTO room_participants (room_id, display_name, session_token_hash, is_admin, is_ready)
       VALUES ($1, $2, $3, FALSE, FALSE)
       RETURNING id`,
      [room.id, displayName, tokenHash]
    );
    const participantId = partInsert.rows[0].id;

    await client.query('UPDATE rooms SET last_activity_at = NOW() WHERE id = $1', [room.id]);
    const snapshot = await buildRoomSnapshotTx(client, room.id, participantId);
    return { roomCode: code, rawToken, snapshot };
  });

  await broadcastRoomUpdate(code, { type: 'PARTICIPANT_JOINED' });
  return result;
}

export async function claimFranchise(params: {
  roomCode: string;
  participantId: string;
  teamId: string;
}): Promise<RoomSnapshot> {
  const code = params.roomCode.toUpperCase();
  const snapshot = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.status !== 'LOBBY') {
      throw new AuctionServiceError('Franchise ownership is locked once the auction starts.', 403);
    }

    const teamRes = await client.query<{ id: string; owner_participant_id: string | null }>(
      'SELECT id, owner_participant_id FROM room_teams WHERE id = $1 AND room_id = $2 FOR UPDATE',
      [params.teamId, room.id]
    );
    if (teamRes.rows.length === 0) {
      throw new AuctionServiceError('Franchise not found in this room.', 404);
    }
    const target = teamRes.rows[0];
    if (target.owner_participant_id && target.owner_participant_id !== params.participantId) {
      throw new AuctionServiceError('That franchise is already claimed by another participant.', 409);
    }

    // Release any previous franchise owned by this participant
    await client.query(
      'UPDATE room_teams SET owner_participant_id = NULL, is_ai = TRUE WHERE room_id = $1 AND owner_participant_id = $2',
      [room.id, params.participantId]
    );

    // Claim target franchise
    await client.query(
      'UPDATE room_teams SET owner_participant_id = $1, is_ai = FALSE WHERE id = $2',
      [params.participantId, target.id]
    );

    await client.query('UPDATE rooms SET last_activity_at = NOW() WHERE id = $1', [room.id]);
    return buildRoomSnapshotTx(client, room.id, params.participantId);
  });

  await broadcastRoomUpdate(code, { type: 'FRANCHISE_CLAIMED' });
  return snapshot;
}

export async function toggleReady(params: {
  roomCode: string;
  participantId: string;
  isReady: boolean;
}): Promise<RoomSnapshot> {
  const code = params.roomCode.toUpperCase();
  const snapshot = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.status !== 'LOBBY') {
      throw new AuctionServiceError('Room already started.');
    }

    await client.query(
      'UPDATE room_participants SET is_ready = $1, last_heartbeat_at = NOW() WHERE id = $2 AND room_id = $3',
      [params.isReady, params.participantId, room.id]
    );

    return buildRoomSnapshotTx(client, room.id, params.participantId);
  });

  await broadcastRoomUpdate(code, { type: 'READY_CHANGED' });
  return snapshot;
}

async function openNextAvailableLotTx(
  client: DbClient,
  room: RoomRow
): Promise<{ completed: boolean; lotIndex: number }> {
  // Mark any lingering CURRENT as SOLD/UNSOLD already handled by caller; find next AVAILABLE
  const nextRes = await client.query<{ id: string; pool_entry_id: string; queue_order: number }>(
    `SELECT id, pool_entry_id, queue_order
     FROM room_players
     WHERE room_id = $1 AND status = 'AVAILABLE'
     ORDER BY queue_order ASC
     LIMIT 1`,
    [room.id]
  );

  if (nextRes.rows.length === 0) {
    await client.query(
      `UPDATE rooms
       SET status = 'COMPLETED',
           auction_phase = 'NONE',
           current_pool_entry_id = NULL,
           current_bid_lakhs = NULL,
           current_bidder_team_id = NULL,
           rtm_eligible_team_id = NULL,
           rtm_counter_bid_lakhs = NULL,
           phase_started_at = NULL,
           phase_expires_at = NULL,
           remaining_ms_on_pause = NULL,
           lot_version = lot_version + 1,
           last_activity_at = NOW()
       WHERE id = $1`,
      [room.id]
    );
    return { completed: true, lotIndex: room.current_lot_index };
  }

  const nextLot = nextRes.rows[0];
  const nextLotIndex = room.current_lot_index + 1;

  await client.query("UPDATE room_players SET status = 'CURRENT' WHERE id = $1", [nextLot.id]);
  await client.query(
    `UPDATE rooms
     SET status = 'ACTIVE',
         auction_phase = 'BIDDING',
         current_lot_index = $1,
         current_pool_entry_id = $2,
         current_bid_lakhs = NULL,
         current_bidder_team_id = NULL,
         rtm_eligible_team_id = NULL,
         rtm_counter_bid_lakhs = NULL,
         phase_started_at = clock_timestamp(),
         phase_expires_at = clock_timestamp() + ($3::int * INTERVAL '1 second'),
         remaining_ms_on_pause = NULL,
         lot_version = lot_version + 1,
         last_activity_at = NOW()
     WHERE id = $4`,
    [nextLotIndex, nextLot.pool_entry_id, room.bid_timer_seconds, room.id]
  );

  return { completed: false, lotIndex: nextLotIndex };
}

export async function startAuction(params: {
  roomCode: string;
  participantId: string;
}): Promise<RoomSnapshot> {
  const code = params.roomCode.toUpperCase();
  const snapshot = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];

    const partRes = await client.query<{ is_admin: boolean }>(
      'SELECT is_admin FROM room_participants WHERE id = $1 AND room_id = $2',
      [params.participantId, room.id]
    );
    if (!partRes.rows[0]?.is_admin) {
      throw new AuctionServiceError('Only the room admin can start the auction.', 403);
    }
    if (room.status !== 'LOBBY') {
      throw new AuctionServiceError('Auction has already started.');
    }

    // Ensure every joined human participant has claimed a franchise (no spectators)
    const unclaimedHumans = await client.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt
       FROM room_participants rp
       LEFT JOIN room_teams rt ON rt.owner_participant_id = rp.id
       WHERE rp.room_id = $1 AND rt.id IS NULL`,
      [room.id]
    );
    if (Number(unclaimedHumans.rows[0].cnt) > 0) {
      throw new AuctionServiceError(
        'Every joined participant must claim a franchise before starting (spectator mode is disabled).'
      );
    }

    const poolRes = await client.query<{
      id: string;
      player_id: string;
      full_name: string;
      nationality: string;
      is_overseas: boolean;
      primary_role: PlayerRole;
      base_price_lakhs: number;
      is_capped: boolean;
      is_marquee: boolean;
      auction_set: string | null;
      auction_order: number;
      previous_franchise_id: string | null;
    }>(
      `SELECT
         hap.id, hap.player_id, hp.full_name, hp.nationality, hp.is_overseas, hp.primary_role,
         hap.base_price_lakhs, hap.is_capped, hap.is_marquee, hap.auction_set, hap.auction_order, hap.previous_franchise_id
       FROM historical_auction_pools hap
       JOIN historical_players hp ON hp.id = hap.player_id
       WHERE hap.season_year = $1
       ORDER BY hap.auction_order ASC`,
      [room.season_year]
    );

    if (poolRes.rows.length === 0) {
      throw new AuctionServiceError(
        `No historical auction pool records available for ${room.season_year}.`
      );
    }

    const orderedPool = sortPoolByOfficialIplOrder(poolRes.rows, room.format);

    // Populate room_players queue in official IPL specialty set order
    for (let i = 0; i < orderedPool.length; i++) {
      const p = orderedPool[i];
      await client.query(
        `INSERT INTO room_players (
           room_id, pool_entry_id, player_id, full_name, nationality, is_overseas,
           primary_role, base_price_lakhs, is_capped, is_marquee, auction_set, previous_franchise_id,
           queue_order, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'AVAILABLE')`,
        [
          room.id,
          p.id,
          p.player_id,
          p.full_name,
          p.nationality,
          p.is_overseas,
          p.primary_role,
          p.base_price_lakhs,
          p.is_capped,
          p.is_marquee,
          p.auction_set,
          p.previous_franchise_id,
          i + 1,
        ]
      );
    }

    // Check if any previous-season squad data exists for this year (>2008)
    const prevCountRes = await client.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM previous_season_squads WHERE auction_year = $1',
      [room.season_year]
    );
    const hasPrevSquads = room.season_year > 2008 && Number(prevCountRes.rows[0].cnt) > 0;

    if (hasPrevSquads) {
      await client.query(
        `UPDATE rooms SET status = 'RETENTION', lot_version = lot_version + 1, last_activity_at = NOW() WHERE id = $1`,
        [room.id]
      );
      return buildRoomSnapshotTx(client, room.id, params.participantId);
    } else {
      // No previous season (2008): zero retentions, zero RTM cards, open Lot 1 immediately
      await client.query(
        'UPDATE room_teams SET retentions_locked = TRUE, rtm_cards_total = 0, rtm_cards_remaining = 0 WHERE room_id = $1',
        [room.id]
      );
      await openNextAvailableLotTx(client, room);
      const snap = await buildRoomSnapshotTx(client, room.id, params.participantId);
      return anchorFreshTimerOnSnapshotTx(client, snap);
    }
  });

  await broadcastRoomUpdate(code, { type: 'AUCTION_STARTED', lotVersion: snapshot.room.lotVersion });
  return snapshot;
}

async function applyTeamRetentionsTx(
  client: DbClient,
  room: RoomRow,
  teamId: string,
  franchiseId: string,
  selectedPlayerIds: string[]
): Promise<void> {
  // Fetch eligible previous-season players for this franchise
  const eligRes = await client.query<{
    player_id: string;
    full_name: string;
    nationality: string;
    is_overseas: boolean;
    primary_role: PlayerRole;
    is_capped: boolean;
    contract_salary_lakhs: number;
    salary_status: 'verified' | 'reported' | 'estimated';
  }>(
    `SELECT
       ps.player_id, hp.full_name, hp.nationality, hp.is_overseas, hp.primary_role,
       ps.is_capped, ps.contract_salary_lakhs, ps.salary_status
     FROM previous_season_squads ps
     JOIN historical_players hp ON hp.id = ps.player_id
     WHERE ps.auction_year = $1 AND ps.franchise_id = $2`,
    [room.season_year, franchiseId]
  );

  const eligMap = new Map(eligRes.rows.map((r) => [r.player_id, r]));
  const selectedRows = selectedPlayerIds.map((pid) => {
    const found = eligMap.get(pid);
    if (!found) {
      throw new AuctionServiceError(
        `Player ${pid} is not eligible for retention by this franchise (not in previous-season squad).`
      );
    }
    return found;
  });

  const validation = validateAndComputeRetentions(
    selectedRows.map((r) => ({
      playerId: r.player_id,
      isCapped: r.is_capped,
      isOverseas: r.is_overseas,
      contractSalaryLakhs: r.contract_salary_lakhs,
      salaryStatus: r.salary_status,
    })),
    room.format,
    room.season_year
  );

  if (!validation.ok) {
    throw new AuctionServiceError(validation.reason);
  }

  // Clear previous tentative retentions for this team (idempotent save)
  await client.query('DELETE FROM room_retentions WHERE room_id = $1 AND team_id = $2', [
    room.id,
    teamId,
  ]);
  await client.query(
    "DELETE FROM team_squad_players WHERE room_id = $1 AND team_id = $2 AND acquired_via = 'RETENTION'",
    [room.id, teamId]
  );

  const profile = getRuleProfile(room.format);
  let overseasCount = 0;

  for (const item of validation.items) {
    const p = eligMap.get(item.playerId)!;
    if (p.is_overseas) overseasCount++;

    await client.query(
      `INSERT INTO room_retentions (room_id, team_id, player_id, is_capped, retention_slot, deduction_lakhs, salary_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        room.id,
        teamId,
        item.playerId,
        item.isCapped,
        item.retentionSlot,
        item.deductionLakhs,
        item.salaryStatus,
      ]
    );

    await client.query(
      `INSERT INTO team_squad_players (room_id, team_id, player_id, full_name, nationality, is_overseas, primary_role, is_capped, price_lakhs, acquired_via)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'RETENTION')`,
      [
        room.id,
        teamId,
        item.playerId,
        p.full_name,
        p.nationality,
        p.is_overseas,
        p.primary_role,
        p.is_capped,
        item.deductionLakhs,
      ]
    );

    // If retained player also appeared in the auction pool, mark RETAINED so they aren't auctioned twice
    await client.query(
      `UPDATE room_players
       SET status = 'RETAINED', sold_to_team_id = $1, sold_price_lakhs = $2, acquired_via = 'RETENTION'
       WHERE room_id = $3 AND player_id = $4`,
      [teamId, item.deductionLakhs, room.id, item.playerId]
    );
  }

  await client.query(
    `UPDATE room_teams
     SET remaining_purse_lakhs = $1,
         spent_lakhs = $2,
         squad_count = $3,
         overseas_count = $4,
         rtm_cards_total = $5,
         rtm_cards_remaining = $5,
         retentions_locked = TRUE
     WHERE id = $6`,
    [
      profile.startingPurseLakhs - validation.totalDeductionLakhs,
      validation.totalDeductionLakhs,
      validation.items.length,
      overseasCount,
      validation.rtmCardsTotal,
      teamId,
    ]
  );
}

export async function submitRetentions(params: {
  roomCode: string;
  participantId: string;
  playerIds: string[];
}): Promise<RoomSnapshot> {
  const code = params.roomCode.toUpperCase();
  const snapshot = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.status !== 'RETENTION') {
      throw new AuctionServiceError('Retentions can only be submitted during the retention phase.');
    }

    const teamRes = await client.query<{
      id: string;
      franchise_id: string;
      retentions_locked: boolean;
    }>(
      'SELECT id, franchise_id, retentions_locked FROM room_teams WHERE room_id = $1 AND owner_participant_id = $2 FOR UPDATE',
      [room.id, params.participantId]
    );
    if (teamRes.rows.length === 0) {
      throw new AuctionServiceError('You do not own a franchise in this room.', 403);
    }
    const team = teamRes.rows[0];
    if (team.retentions_locked) {
      throw new AuctionServiceError('Your retentions are already locked.');
    }

    await applyTeamRetentionsTx(client, room, team.id, team.franchise_id, params.playerIds);

    // Check if all human teams have locked retentions; if so, resolve AI retentions and open Lot 1!
    const unlockedHumans = await client.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM room_teams WHERE room_id = $1 AND is_ai = FALSE AND retentions_locked = FALSE',
      [room.id]
    );

    if (Number(unlockedHumans.rows[0].cnt) === 0) {
      await finalizeAiRetentionsAndOpenBiddingTx(client, room);
      const snap = await buildRoomSnapshotTx(client, room.id, params.participantId);
      return anchorFreshTimerOnSnapshotTx(client, snap);
    } else {
      await client.query('UPDATE rooms SET lot_version = lot_version + 1, last_activity_at = NOW() WHERE id = $1', [
        room.id,
      ]);
      return buildRoomSnapshotTx(client, room.id, params.participantId);
    }
  });

  await broadcastRoomUpdate(code, {
    type: 'RETENTIONS_UPDATED',
    lotVersion: snapshot.room.lotVersion,
  });
  return snapshot;
}

async function finalizeAiRetentionsAndOpenBiddingTx(
  client: DbClient,
  room: RoomRow
): Promise<void> {
  const aiTeams = await client.query<{
    id: string;
    franchise_id: string;
    ai_personality: AiPersonality | null;
  }>(
    'SELECT id, franchise_id, ai_personality FROM room_teams WHERE room_id = $1 AND is_ai = TRUE AND retentions_locked = FALSE',
    [room.id]
  );

  for (const ai of aiTeams.rows) {
    const eligRes = await client.query<{
      player_id: string;
      full_name: string;
      nationality: string;
      is_overseas: boolean;
      primary_role: PlayerRole;
      is_capped: boolean;
      contract_salary_lakhs: number;
      salary_status: 'verified' | 'reported' | 'estimated';
    }>(
      `SELECT
         ps.player_id, hp.full_name, hp.nationality, hp.is_overseas, hp.primary_role,
         ps.is_capped, ps.contract_salary_lakhs, ps.salary_status
       FROM previous_season_squads ps
       JOIN historical_players hp ON hp.id = ps.player_id
       WHERE ps.auction_year = $1 AND ps.franchise_id = $2`,
      [room.season_year, ai.franchise_id]
    );

    const picked = selectAiRetentions({
      eligible: eligRes.rows.map((r) => ({
        playerId: r.player_id,
        fullName: r.full_name,
        nationality: r.nationality,
        isOverseas: r.is_overseas,
        primaryRole: r.primary_role,
        isCapped: r.is_capped,
        contractSalaryLakhs: r.contract_salary_lakhs,
        salaryStatus: r.salary_status,
      })),
      format: room.format,
      seasonYear: room.season_year,
      personality: ai.ai_personality ?? 'BALANCED',
    });

    await applyTeamRetentionsTx(
      client,
      room,
      ai.id,
      ai.franchise_id,
      picked.map((p) => p.playerId)
    );
  }

  await openNextAvailableLotTx(client, room);
}

export async function adminProceedToBidding(params: {
  roomCode: string;
  participantId: string;
}): Promise<RoomSnapshot> {
  const code = params.roomCode.toUpperCase();
  const snapshot = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.admin_participant_id !== params.participantId) {
      throw new AuctionServiceError('Only the admin can proceed to live bidding.', 403);
    }
    if (room.status !== 'RETENTION') {
      throw new AuctionServiceError('Room is not in the retention phase.');
    }

    // Lock any remaining unlocked human teams with 0 retentions
    const unlockedHumans = await client.query<{ id: string; franchise_id: string }>(
      'SELECT id, franchise_id FROM room_teams WHERE room_id = $1 AND is_ai = FALSE AND retentions_locked = FALSE',
      [room.id]
    );
    for (const h of unlockedHumans.rows) {
      await applyTeamRetentionsTx(client, room, h.id, h.franchise_id, []);
    }

    await finalizeAiRetentionsAndOpenBiddingTx(client, room);
    const snap = await buildRoomSnapshotTx(client, room.id, params.participantId);
    return anchorFreshTimerOnSnapshotTx(client, snap);
  });

  await broadcastRoomUpdate(code, {
    type: 'LIVE_BIDDING_STARTED',
    lotVersion: snapshot.room.lotVersion,
  });
  return snapshot;
}

async function awardPlayerTx(
  client: DbClient,
  room: RoomRow,
  winnerTeamId: string,
  priceLakhs: number,
  acquiredVia: 'AUCTION' | 'RTM' | 'AI_FILL',
  consumeRtmCard: boolean
): Promise<void> {
  const lotRes = await client.query<{
    id: string;
    player_id: string;
    full_name: string;
    nationality: string;
    is_overseas: boolean;
    primary_role: PlayerRole;
    is_capped: boolean;
  }>(
    "SELECT id, player_id, full_name, nationality, is_overseas, primary_role, is_capped FROM room_players WHERE room_id = $1 AND status = 'CURRENT'",
    [room.id]
  );
  if (lotRes.rows.length === 0) return;
  const lot = lotRes.rows[0];

  const teamRes = await client.query<{
    remaining_purse_lakhs: number;
    squad_count: number;
    overseas_count: number;
    rtm_cards_remaining: number;
  }>(
    'SELECT remaining_purse_lakhs, squad_count, overseas_count, rtm_cards_remaining FROM room_teams WHERE id = $1 FOR UPDATE',
    [winnerTeamId]
  );
  if (teamRes.rows.length === 0) {
    throw new AuctionServiceError('Winning team not found.', 404);
  }
  const team = teamRes.rows[0];

  const check = validateTeamPurchaseEligibility(
    {
      remainingPurseLakhs: team.remaining_purse_lakhs,
      squadCount: team.squad_count,
      overseasCount: team.overseas_count,
    },
    { isOverseas: lot.is_overseas },
    priceLakhs,
    room.format
  );
  if (!check.ok) {
    throw new AuctionServiceError(check.reason, 409);
  }

  await client.query(
    `UPDATE room_players
     SET status = 'SOLD', sold_to_team_id = $1, sold_price_lakhs = $2, acquired_via = $3
     WHERE id = $4`,
    [winnerTeamId, priceLakhs, acquiredVia, lot.id]
  );

  await client.query(
    `INSERT INTO team_squad_players (
       room_id, team_id, player_id, full_name, nationality, is_overseas,
       primary_role, is_capped, price_lakhs, acquired_via
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      room.id,
      winnerTeamId,
      lot.player_id,
      lot.full_name,
      lot.nationality,
      lot.is_overseas,
      lot.primary_role,
      lot.is_capped,
      priceLakhs,
      acquiredVia,
    ]
  );

  await client.query(
    `UPDATE room_teams
     SET remaining_purse_lakhs = remaining_purse_lakhs - $1,
         spent_lakhs = spent_lakhs + $1,
         squad_count = squad_count + 1,
         overseas_count = overseas_count + $2,
         rtm_cards_remaining = rtm_cards_remaining - $3
     WHERE id = $4`,
    [priceLakhs, lot.is_overseas ? 1 : 0, consumeRtmCard ? 1 : 0, winnerTeamId]
  );
}

async function resolveHammerOrOpenRtmTx(
  client: DbClient,
  room: RoomRow,
  bidderTeamId: string | null,
  bidLakhs: number | null
): Promise<{ eventType: string; message: string }> {
  const lotRes = await client.query<{
    id: string;
    player_id: string;
    full_name: string;
    is_overseas: boolean;
    is_capped: boolean;
    previous_franchise_id: string | null;
  }>(
    "SELECT id, player_id, full_name, is_overseas, is_capped, previous_franchise_id FROM room_players WHERE room_id = $1 AND status = 'CURRENT'",
    [room.id]
  );
  if (lotRes.rows.length === 0) {
    return { eventType: 'NOOP', message: '' };
  }
  const lot = lotRes.rows[0];

  if (!bidderTeamId || bidLakhs === null) {
    await client.query("UPDATE room_players SET status = 'UNSOLD' WHERE id = $1", [lot.id]);
    await openNextAvailableLotTx(client, room);
    return { eventType: 'LOT_UNSOLD', message: `${lot.full_name} went unsold.` };
  }

  // Check Mega RTM eligibility
  const bidderTeamRes = await client.query<{ franchise_id: string; short_code: string }>(
    'SELECT franchise_id, short_code FROM room_teams WHERE id = $1',
    [bidderTeamId]
  );
  const bidderTeam = bidderTeamRes.rows[0];

  if (room.format === 'MEGA' && lot.previous_franchise_id) {
    const prevTeamRes = await client.query<{
      id: string;
      short_code: string;
      is_ai: boolean;
      rtm_cards_remaining: number;
      remaining_purse_lakhs: number;
      squad_count: number;
      overseas_count: number;
    }>(
      'SELECT id, short_code, is_ai, rtm_cards_remaining, remaining_purse_lakhs, squad_count, overseas_count FROM room_teams WHERE room_id = $1 AND franchise_id = $2',
      [room.id, lot.previous_franchise_id]
    );

    const prevTeam = prevTeamRes.rows[0] ?? null;
    let cappedUsed = 0;
    let uncappedUsed = 0;
    if (prevTeam) {
      const countsRes = await client.query<{ is_capped: boolean; cnt: string | number }>(
        `SELECT is_capped, COUNT(*) AS cnt
         FROM team_squad_players
         WHERE room_id = $1 AND team_id = $2 AND acquired_via IN ('RETENTION', 'RTM')
         GROUP BY is_capped`,
        [room.id, prevTeam.id]
      );
      for (const r of countsRes.rows) {
        if (r.is_capped) cappedUsed = Number(r.cnt);
        else uncappedUsed = Number(r.cnt);
      }
    }

    const rtmCheck = checkRtmEligibilityForLot({
      format: room.format,
      seasonYear: room.season_year,
      previousFranchiseId: lot.previous_franchise_id,
      winningTeamFranchiseId: bidderTeam.franchise_id,
      eligibleTeam: prevTeam
        ? {
            id: prevTeam.id,
            rtmCardsRemaining: prevTeam.rtm_cards_remaining,
            remainingPurseLakhs: prevTeam.remaining_purse_lakhs,
            squadCount: prevTeam.squad_count,
            overseasCount: prevTeam.overseas_count,
          }
        : null,
      playerIsCapped: lot.is_capped,
      playerIsOverseas: lot.is_overseas,
      eligibleTeamCappedUsed: cappedUsed,
      eligibleTeamUncappedUsed: uncappedUsed,
      currentBidLakhs: bidLakhs,
    });

    if (rtmCheck.eligible && prevTeam) {
      // Transition to Step 1 of RTM!
      await client.query(
        `UPDATE rooms
         SET auction_phase = 'RTM_ASK_ORIGINAL',
             current_bid_lakhs = $1,
             current_bidder_team_id = $2,
             rtm_eligible_team_id = $3,
             rtm_counter_bid_lakhs = NULL,
             phase_started_at = clock_timestamp(),
             phase_expires_at = clock_timestamp() + ($4::int * INTERVAL '1 second'),
             lot_version = lot_version + 1,
             last_activity_at = NOW()
         WHERE id = $5`,
        [bidLakhs, bidderTeamId, prevTeam.id, room.rtm_timer_seconds, room.id]
      );

      // If AI owns Team A (RTM holder), resolve Step 1 automatically!
      let rtmMsg = `RTM decision requested from ${prevTeam.short_code} for ${lot.full_name}.`;
      if (prevTeam.is_ai) {
        const aiMsg = await resolveAiRtmIfApplicableTx(client, room.id);
        if (aiMsg) rtmMsg = aiMsg;
      }

      return {
        eventType: 'RTM_REQUIRED',
        message: rtmMsg,
      };
    }
  }

  // Direct sale (Mini auction or no eligible RTM)
  await awardPlayerTx(client, room, bidderTeamId, bidLakhs, 'AUCTION', false);
  await openNextAvailableLotTx(client, room);
  return {
    eventType: 'LOT_SOLD',
    message: `${lot.full_name} sold to ${bidderTeam.short_code}.`,
  };
}

async function resolveAiRtmIfApplicableTx(
  client: DbClient,
  roomId: string
): Promise<string | null> {
  let latestMsg: string | null = null;
  // Run up to 3 transitions in case both Team A and Team B are AI!
  for (let step = 0; step < 3; step++) {
    const roomRes = await client.query<RoomRow>('SELECT * FROM rooms WHERE id = $1', [roomId]);
    const room = roomRes.rows[0];
    if (!room || room.status !== 'ACTIVE' || room.is_paused) return latestMsg;
    if (
      room.auction_phase !== 'RTM_ASK_ORIGINAL' &&
      room.auction_phase !== 'RTM_COUNTER_BID' &&
      room.auction_phase !== 'RTM_FINAL_MATCH'
    ) {
      return latestMsg;
    }

    const fakePartIdRes = await client.query<{ id: string }>(
      'SELECT id FROM room_participants WHERE room_id = $1 LIMIT 1',
      [roomId]
    );
    const snap = await buildRoomSnapshotTx(client, roomId, fakePartIdRes.rows[0].id);
    if (!snap.currentPlayer) return latestMsg;

    const teamA = snap.teams.find((t) => t.id === room.rtm_eligible_team_id);
    const teamB = snap.teams.find((t) => t.id === room.current_bidder_team_id);
    if (!teamA || !teamB) return latestMsg;

    const remainingPool = snap.queue.filter((q) => q.status === 'AVAILABLE');

    if (room.auction_phase === 'RTM_ASK_ORIGINAL') {
      if (!teamA.isAi) return latestMsg;
      const wantsRtm = decideAiRtmAsk({
        roomId: room.id,
        team: teamA,
        player: snap.currentPlayer,
        remainingPool,
        currentBidLakhs: room.current_bid_lakhs!,
        format: room.format,
      });
      latestMsg = await handleRtmAskDecisionTx(client, room, wantsRtm);
    } else if (room.auction_phase === 'RTM_COUNTER_BID') {
      if (!teamB.isAi) return latestMsg;
      const counter = decideAiRtmCounterBid({
        roomId: room.id,
        team: teamB,
        player: snap.currentPlayer,
        remainingPool,
        currentBidLakhs: room.current_bid_lakhs!,
        format: room.format,
      });
      latestMsg = await handleRtmCounterBidTx(client, room, counter);
    } else if (room.auction_phase === 'RTM_FINAL_MATCH') {
      if (!teamA.isAi) return latestMsg;
      const targetPrice = room.rtm_counter_bid_lakhs ?? room.current_bid_lakhs!;
      const matches = decideAiRtmFinalMatch({
        roomId: room.id,
        team: teamA,
        player: snap.currentPlayer,
        remainingPool,
        counterBidLakhs: targetPrice,
        format: room.format,
      });
      latestMsg = await handleRtmFinalMatchTx(client, room, matches);
    }
  }
  return latestMsg;
}

async function handleRtmAskDecisionTx(
  client: DbClient,
  room: RoomRow,
  exerciseRtm: boolean
): Promise<string> {
  if (!exerciseRtm) {
    await awardPlayerTx(
      client,
      room,
      room.current_bidder_team_id!,
      room.current_bid_lakhs!,
      'AUCTION',
      false
    );
    await openNextAvailableLotTx(client, room);
    return 'RTM declined; sold to highest bidder.';
  }

  await client.query(
    `UPDATE rooms
     SET auction_phase = 'RTM_COUNTER_BID',
         phase_started_at = clock_timestamp(),
         phase_expires_at = clock_timestamp() + ($1::int * INTERVAL '1 second'),
         lot_version = lot_version + 1,
         last_activity_at = NOW()
     WHERE id = $2`,
    [room.rtm_timer_seconds, room.id]
  );
  return 'RTM exercised; awaiting counter-bid.';
}

async function handleRtmCounterBidTx(
  client: DbClient,
  room: RoomRow,
  counterBidLakhs: number | null
): Promise<string> {
  const finalPrice = counterBidLakhs ?? room.current_bid_lakhs!;
  await client.query(
    `UPDATE rooms
     SET auction_phase = 'RTM_FINAL_MATCH',
         rtm_counter_bid_lakhs = $1,
         phase_started_at = clock_timestamp(),
         phase_expires_at = clock_timestamp() + ($2::int * INTERVAL '1 second'),
         lot_version = lot_version + 1,
         last_activity_at = NOW()
     WHERE id = $3`,
    [finalPrice, room.rtm_timer_seconds, room.id]
  );
  return counterBidLakhs
    ? 'Counter-bid submitted; awaiting final RTM decision.'
    : 'No counter-bid increase; awaiting final RTM confirmation.';
}

async function handleRtmFinalMatchTx(
  client: DbClient,
  room: RoomRow,
  matchBid: boolean
): Promise<string> {
  const finalPrice = room.rtm_counter_bid_lakhs ?? room.current_bid_lakhs!;
  if (matchBid) {
    await awardPlayerTx(client, room, room.rtm_eligible_team_id!, finalPrice, 'RTM', true);
    await openNextAvailableLotTx(client, room);
    return 'RTM matched! Player sold to original franchise.';
  }
  await awardPlayerTx(client, room, room.current_bidder_team_id!, finalPrice, 'AUCTION', false);
  await openNextAvailableLotTx(client, room);
  return 'RTM declined on final match; sold to counter-bidding franchise.';
}

export async function placeBid(params: {
  roomCode: string;
  participantId: string;
  idempotencyKey?: string;
  expectedLotVersion?: number;
  expectedPoolEntryId?: string;
  expectedCurrentBidLakhs?: number | null;
}): Promise<{ snapshot: RoomSnapshot; message: string }> {
  const code = params.roomCode.toUpperCase();
  const res = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1 FOR UPDATE`,
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    const dbNowMs = getRoomDbNowMs(room);

    if (params.idempotencyKey) {
      const idem = await client.query(
        'INSERT INTO room_action_idempotency (room_id, idempotency_key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING idempotency_key',
        [room.id, params.idempotencyKey]
      );
      if (idem.rows.length === 0) {
        return {
          snapshot: await buildRoomSnapshotTx(client, room.id, params.participantId),
          message: 'Duplicate bid ignored.',
        };
      }
    }

    if (room.status !== 'ACTIVE' || room.auction_phase !== 'BIDDING') {
      throw new AuctionServiceError('Bidding is not active right now.', 409);
    }
    if (room.is_paused) {
      throw new AuctionServiceError('Auction is currently paused by the admin.', 409);
    }
    if (params.expectedPoolEntryId !== undefined || params.expectedCurrentBidLakhs !== undefined) {
      if (
        (params.expectedPoolEntryId !== undefined &&
          params.expectedPoolEntryId !== room.current_pool_entry_id) ||
        (params.expectedCurrentBidLakhs !== undefined &&
          params.expectedCurrentBidLakhs !== room.current_bid_lakhs)
      ) {
        throw new AuctionServiceError('Auction state updated; please review the latest bid.', 409);
      }
    } else if (
      params.expectedLotVersion !== undefined &&
      params.expectedLotVersion !== room.lot_version
    ) {
      throw new AuctionServiceError('Auction state updated; please review the latest bid.', 409);
    }

    const expiresMs = toMs(room.phase_expires_at);
    if (expiresMs !== null && dbNowMs > expiresMs + 800) {
      throw new AuctionServiceError('Bid timer has already expired for this lot.', 409);
    }

    const teamRes = await client.query<{
      id: string;
      short_code: string;
      remaining_purse_lakhs: number;
      squad_count: number;
      overseas_count: number;
    }>(
      'SELECT id, short_code, remaining_purse_lakhs, squad_count, overseas_count FROM room_teams WHERE room_id = $1 AND owner_participant_id = $2 FOR UPDATE',
      [room.id, params.participantId]
    );
    if (teamRes.rows.length === 0) {
      throw new AuctionServiceError('You must own a franchise to bid.', 403);
    }
    const team = teamRes.rows[0];

    if (room.current_bidder_team_id === team.id) {
      throw new AuctionServiceError('Your franchise already holds the highest bid.', 409);
    }

    const lotRes = await client.query<{ base_price_lakhs: number; is_overseas: boolean; full_name: string }>(
      "SELECT base_price_lakhs, is_overseas, full_name FROM room_players WHERE room_id = $1 AND status = 'CURRENT'",
      [room.id]
    );
    if (lotRes.rows.length === 0) {
      throw new AuctionServiceError('No active player on the block.', 409);
    }
    const lot = lotRes.rows[0];

    const nextBid = getNextLegalBidLakhs(room.current_bid_lakhs, lot.base_price_lakhs, room.format);
    const check = validateTeamPurchaseEligibility(
      {
        remainingPurseLakhs: team.remaining_purse_lakhs,
        squadCount: team.squad_count,
        overseasCount: team.overseas_count,
      },
      { isOverseas: lot.is_overseas },
      nextBid,
      room.format
    );
    if (!check.ok) {
      throw new AuctionServiceError(check.reason, 409);
    }

    // Remove skip if team changes mind via bid
    await client.query(
      'DELETE FROM room_lot_skips WHERE room_id = $1 AND lot_index = $2 AND team_id = $3',
      [room.id, room.current_lot_index, team.id]
    );

    const updRes = await client.query<{
      lot_version: number;
      started_ms: number | string;
      expires_ms: number | string;
      db_now_ms: number | string;
    }>(
      `UPDATE rooms
       SET current_bid_lakhs = $1,
           current_bidder_team_id = $2,
           phase_started_at = clock_timestamp(),
           phase_expires_at = clock_timestamp() + ($3::int * INTERVAL '1 second'),
           lot_version = lot_version + 1,
           last_activity_at = NOW()
       WHERE id = $4
       RETURNING
         lot_version,
         (EXTRACT(EPOCH FROM phase_started_at) * 1000)::double precision AS started_ms,
         (EXTRACT(EPOCH FROM phase_expires_at) * 1000)::double precision AS expires_ms,
         (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::double precision AS db_now_ms`,
      [nextBid, team.id, room.bid_timer_seconds, room.id]
    );

    return {
      updated: updRes.rows[0],
      nextBid,
      basePriceLakhs: lot.base_price_lakhs,
      format: room.format,
      teamId: team.id,
      teamCode: team.short_code,
      snapshot: null as RoomSnapshot | null,
      message: `${team.short_code} bid placed.`,
    };
  });

  // Load full snapshot cleanly in parallel AFTER releasing the row lock
  const snapshot =
    res.snapshot ?? (await getRoomSnapshot(code, params.participantId));
  if (res.updated) {
    snapshot.room.currentBidLakhs = res.nextBid;
    snapshot.room.currentBidderTeamId = res.teamId;
    snapshot.room.nextLegalBidLakhs = getNextLegalBidLakhs(
      res.nextBid,
      res.basePriceLakhs,
      res.format
    );
    snapshot.room.lotVersion = Math.max(snapshot.room.lotVersion, res.updated.lot_version);
    snapshot.room.phaseStartedAtMs = Number(res.updated.started_ms);
    snapshot.room.phaseExpiresAtMs = Number(res.updated.expires_ms);
    snapshot.serverNowMs = Number(res.updated.db_now_ms);
  }

  await broadcastRoomUpdate(code, {
    type: 'BID_PLACED',
    lotVersion: snapshot.room.lotVersion,
    message: res.message,
  });
  return { snapshot, message: res.message };
}

export async function skipLot(params: {
  roomCode: string;
  participantId: string;
  expectedLotIndex?: number;
  expectedLotVersion?: number;
}): Promise<{ snapshot: RoomSnapshot; message: string }> {
  const code = params.roomCode.toUpperCase();
  const res = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1 FOR UPDATE`,
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.status !== 'ACTIVE' || room.auction_phase !== 'BIDDING' || room.is_paused) {
      throw new AuctionServiceError('Cannot skip right now.', 409);
    }
    if (
      params.expectedLotIndex !== undefined &&
      params.expectedLotIndex !== room.current_lot_index
    ) {
      return {
        snapshot: await buildRoomSnapshotTx(client, room.id, params.participantId),
        message: 'Lot already advanced.',
      };
    }

    const teamRes = await client.query<{ id: string }>(
      'SELECT id FROM room_teams WHERE room_id = $1 AND owner_participant_id = $2',
      [room.id, params.participantId]
    );
    if (teamRes.rows.length === 0) {
      throw new AuctionServiceError('You do not own a franchise in this room.', 403);
    }
    const myTeamId = teamRes.rows[0].id;

    if (room.current_bidder_team_id === myTeamId) {
      throw new AuctionServiceError('You hold the highest bid and cannot skip this lot.');
    }

    await client.query(
      'INSERT INTO room_lot_skips (room_id, lot_index, team_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [room.id, room.current_lot_index, myTeamId]
    );

    // Check if ALL human teams have skipped (and none holds the current highest bid)
    const humanTeamsRes = await client.query<{ id: string }>(
      'SELECT id FROM room_teams WHERE room_id = $1 AND is_ai = FALSE',
      [room.id]
    );
    const skipsRes = await client.query<{ team_id: string }>(
      'SELECT team_id FROM room_lot_skips WHERE room_id = $1 AND lot_index = $2',
      [room.id, room.current_lot_index]
    );
    const skippedSet = new Set(skipsRes.rows.map((s) => s.team_id));
    const allHumansSkipped =
      humanTeamsRes.rows.length > 0 &&
      humanTeamsRes.rows.every((h) => skippedSet.has(h.id)) &&
      !humanTeamsRes.rows.some((h) => h.id === room.current_bidder_team_id);

    let message = 'Skipped current player.';

    if (allHumansSkipped) {
      // Promptly resolve AI decisions in a single server transaction!
      const snapBefore = await buildRoomSnapshotTx(client, room.id, params.participantId);
      if (snapBefore.currentPlayer) {
        const aiResult = resolveAiOnlyLot({
          roomId: room.id,
          teams: snapBefore.teams,
          skippedTeamIds: skippedSet,
          player: snapBefore.currentPlayer,
          remainingPool: snapBefore.queue.filter((q) => q.status === 'AVAILABLE'),
          currentBidLakhs: room.current_bid_lakhs,
          currentBidderTeamId: room.current_bidder_team_id,
          format: room.format,
        });
        const outcome = await resolveHammerOrOpenRtmTx(
          client,
          room,
          aiResult?.winnerTeamId ?? null,
          aiResult?.finalPriceLakhs ?? null
        );
        message = outcome.message || message;
      }
      const snapshot = await anchorFreshTimerOnSnapshotTx(
        client,
        await buildRoomSnapshotTx(client, room.id, params.participantId)
      );
      return { snapshot, message };
    } else {
      await client.query(
        'UPDATE rooms SET lot_version = lot_version + 1, last_activity_at = NOW() WHERE id = $1',
        [room.id]
      );
      const snapshot = await buildRoomSnapshotTx(client, room.id, params.participantId);
      return { snapshot, message };
    }
  });

  await broadcastRoomUpdate(code, {
    type: 'LOT_SKIPPED',
    lotVersion: res.snapshot.room.lotVersion,
    message: res.message,
  });
  return res;
}

export async function runAiStep(params: {
  roomCode: string;
  participantId: string;
  expectedLotVersion: number;
}): Promise<{ snapshot: RoomSnapshot; acted: boolean; message?: string }> {
  const code = params.roomCode.toUpperCase();

  // Read snapshot in parallel WITHOUT holding a FOR UPDATE lock so human bids are never blocked!
  const snap = await getRoomSnapshot(code, params.participantId);
  if (
    snap.room.status !== 'ACTIVE' ||
    snap.room.isPaused ||
    snap.room.auctionPhase !== 'BIDDING' ||
    snap.room.lotVersion !== params.expectedLotVersion ||
    !snap.currentPlayer
  ) {
    return { snapshot: snap, acted: false };
  }

  const skippedSet = new Set(snap.skippedTeamIds);
  const nextAi = pickNextAiBidder({
    roomId: snap.room.id,
    teams: snap.teams,
    skippedTeamIds: skippedSet,
    player: snap.currentPlayer,
    remainingPool: snap.queue.filter((q) => q.status === 'AVAILABLE'),
    currentBidLakhs: snap.room.currentBidLakhs,
    currentBidderTeamId: snap.room.currentBidderTeamId,
    format: snap.room.format,
  });

  if (!nextAi) {
    return { snapshot: snap, acted: false };
  }

  // Atomic optimistic CAS write: only succeeds if lot_version is still expectedLotVersion and timer has not expired!
  const updatedRes = await dbQuery<{
    lot_version: number;
    started_ms: number | string;
    expires_ms: number | string;
    db_now_ms: number | string;
  }>(
    `UPDATE rooms
     SET current_bid_lakhs = $1,
         current_bidder_team_id = $2,
         phase_started_at = clock_timestamp(),
         phase_expires_at = clock_timestamp() + ($3::int * INTERVAL '1 second'),
         lot_version = lot_version + 1,
         last_activity_at = NOW()
     WHERE id = $4
       AND status = 'ACTIVE'
       AND is_paused = FALSE
       AND auction_phase = 'BIDDING'
       AND lot_version = $5
       AND (phase_expires_at IS NULL OR phase_expires_at > clock_timestamp())
     RETURNING
       lot_version,
       (EXTRACT(EPOCH FROM phase_started_at) * 1000)::double precision AS started_ms,
       (EXTRACT(EPOCH FROM phase_expires_at) * 1000)::double precision AS expires_ms,
       (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::double precision AS db_now_ms`,
    [
      nextAi.bidLakhs,
      nextAi.team.id,
      snap.room.bidTimerSeconds,
      snap.room.id,
      params.expectedLotVersion,
    ]
  );

  if (updatedRes.rows.length === 0) {
    // A human bid, skip, or expiry happened while we evaluated — yield cleanly!
    const latest = await getRoomSnapshot(code, params.participantId);
    return { snapshot: latest, acted: false };
  }

  const u = updatedRes.rows[0];
  snap.room.currentBidLakhs = nextAi.bidLakhs;
  snap.room.currentBidderTeamId = nextAi.team.id;
  snap.room.nextLegalBidLakhs = getNextLegalBidLakhs(
    nextAi.bidLakhs,
    snap.currentPlayer.basePriceLakhs,
    snap.room.format
  );
  snap.room.lotVersion = u.lot_version;
  snap.room.phaseStartedAtMs = Number(u.started_ms);
  snap.room.phaseExpiresAtMs = Number(u.expires_ms);
  snap.serverNowMs = Number(u.db_now_ms);

  const msg = `${nextAi.team.shortCode} placed an AI bid.`;
  await broadcastRoomUpdate(code, {
    type: 'BID_PLACED',
    lotVersion: snap.room.lotVersion,
    message: msg,
  });

  return { snapshot: snap, acted: true, message: msg };
}

export async function tickAuctionExpiry(params: {
  roomCode: string;
  participantId: string;
  expectedLotVersion?: number;
  expectedPhase?: string;
}): Promise<{ snapshot: RoomSnapshot; advanced: boolean; message?: string }> {
  const code = params.roomCode.toUpperCase();
  const res = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1 FOR UPDATE`,
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    const dbNowMs = getRoomDbNowMs(room);

    if (
      (params.expectedLotVersion !== undefined && params.expectedLotVersion !== room.lot_version) ||
      (params.expectedPhase !== undefined && params.expectedPhase !== room.auction_phase)
    ) {
      return {
        snapshot: await buildRoomSnapshotTx(client, room.id, params.participantId),
        advanced: false,
      };
    }

    const expiresMs = toMs(room.phase_expires_at);
    if (room.status !== 'ACTIVE' || room.is_paused || !expiresMs || dbNowMs < expiresMs) {
      return {
        snapshot: await buildRoomSnapshotTx(client, room.id, params.participantId),
        advanced: false,
      };
    }

    let message = '';
    if (room.auction_phase === 'BIDDING') {
      const outcome = await resolveHammerOrOpenRtmTx(
        client,
        room,
        room.current_bidder_team_id,
        room.current_bid_lakhs
      );
      message = outcome.message;
    } else if (room.auction_phase === 'RTM_ASK_ORIGINAL') {
      // Timeout = Decline RTM
      message = await handleRtmAskDecisionTx(client, room, false);
    } else if (room.auction_phase === 'RTM_COUNTER_BID') {
      // Timeout = No counter-bid increase -> move to final RTM check at existing bid
      message = await handleRtmCounterBidTx(client, room, null);
      const aiMsg = await resolveAiRtmIfApplicableTx(client, room.id);
      if (aiMsg) message = aiMsg;
    } else if (room.auction_phase === 'RTM_FINAL_MATCH') {
      // Timeout = Decline final match
      message = await handleRtmFinalMatchTx(client, room, false);
    }

    const snapshot = await anchorFreshTimerOnSnapshotTx(
      client,
      await buildRoomSnapshotTx(client, room.id, params.participantId)
    );
    return { snapshot, advanced: true, message };
  });

  if (res.advanced) {
    await broadcastRoomUpdate(code, {
      type: 'LOT_ADVANCED',
      lotVersion: res.snapshot.room.lotVersion,
      message: res.message,
    });
  }
  return res;
}

export async function submitRtmAction(params: {
  roomCode: string;
  participantId: string;
  decision?: 'YES' | 'NO';
  counterBidLakhs?: number | null;
}): Promise<{ snapshot: RoomSnapshot; message: string }> {
  const code = params.roomCode.toUpperCase();
  const res = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1 FOR UPDATE`,
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    const dbNowMs = getRoomDbNowMs(room);

    if (room.status !== 'ACTIVE' || room.is_paused) {
      throw new AuctionServiceError('Auction is not active.', 409);
    }

    const teamRes = await client.query<{
      id: string;
      remaining_purse_lakhs: number;
      squad_count: number;
      overseas_count: number;
    }>(
      'SELECT id, remaining_purse_lakhs, squad_count, overseas_count FROM room_teams WHERE room_id = $1 AND owner_participant_id = $2 FOR UPDATE',
      [room.id, params.participantId]
    );
    if (teamRes.rows.length === 0) {
      throw new AuctionServiceError('You do not own a franchise in this room.', 403);
    }
    const myTeam = teamRes.rows[0];

    let message = '';

    if (room.auction_phase === 'RTM_ASK_ORIGINAL') {
      if (myTeam.id !== room.rtm_eligible_team_id) {
        throw new AuctionServiceError('Only the RTM-eligible franchise can make this decision.', 403);
      }
      if (params.decision !== 'YES' && params.decision !== 'NO') {
        throw new AuctionServiceError('Choose Yes or No.');
      }
      message = await handleRtmAskDecisionTx(client, room, params.decision === 'YES');
      if (params.decision === 'YES') {
        const aiMsg = await resolveAiRtmIfApplicableTx(client, room.id);
        if (aiMsg) message = aiMsg;
      }
    } else if (room.auction_phase === 'RTM_COUNTER_BID') {
      if (myTeam.id !== room.current_bidder_team_id) {
        throw new AuctionServiceError('Only the highest bidder can enter the RTM counter-bid.', 403);
      }
      if (params.counterBidLakhs !== null && params.counterBidLakhs !== undefined) {
        const lotRes = await client.query<{ is_overseas: boolean }>(
          "SELECT is_overseas FROM room_players WHERE room_id = $1 AND status = 'CURRENT'",
          [room.id]
        );
        const check = isValidManualCounterBid(
          params.counterBidLakhs,
          room.current_bid_lakhs!,
          myTeam.remaining_purse_lakhs,
          room.format
        );
        if (!check.ok) {
          throw new AuctionServiceError(check.reason, 400);
        }
        const elig = validateTeamPurchaseEligibility(
          {
            remainingPurseLakhs: myTeam.remaining_purse_lakhs,
            squadCount: myTeam.squad_count,
            overseasCount: myTeam.overseas_count,
          },
          { isOverseas: lotRes.rows[0]?.is_overseas ?? false },
          params.counterBidLakhs,
          room.format
        );
        if (!elig.ok) throw new AuctionServiceError(elig.reason, 409);
      }
      message = await handleRtmCounterBidTx(client, room, params.counterBidLakhs ?? null);
      const aiMsg = await resolveAiRtmIfApplicableTx(client, room.id);
      if (aiMsg) message = aiMsg;
    } else if (room.auction_phase === 'RTM_FINAL_MATCH') {
      if (myTeam.id !== room.rtm_eligible_team_id) {
        throw new AuctionServiceError('Only the RTM-eligible franchise can match or decline.', 403);
      }
      if (params.decision !== 'YES' && params.decision !== 'NO') {
        throw new AuctionServiceError('Choose Yes, match or No, decline.');
      }
      if (params.decision === 'YES') {
        const targetPrice = room.rtm_counter_bid_lakhs ?? room.current_bid_lakhs!;
        const lotRes = await client.query<{ is_overseas: boolean }>(
          "SELECT is_overseas FROM room_players WHERE room_id = $1 AND status = 'CURRENT'",
          [room.id]
        );
        const elig = validateTeamPurchaseEligibility(
          {
            remainingPurseLakhs: myTeam.remaining_purse_lakhs,
            squadCount: myTeam.squad_count,
            overseasCount: myTeam.overseas_count,
          },
          { isOverseas: lotRes.rows[0]?.is_overseas ?? false },
          targetPrice,
          room.format
        );
        if (!elig.ok) {
          throw new AuctionServiceError(`Cannot match counter-bid: ${elig.reason}`, 409);
        }
      }
      message = await handleRtmFinalMatchTx(client, room, params.decision === 'YES');
    } else {
      throw new AuctionServiceError('Room is not currently in an RTM decision phase.', 409);
    }

    const snapshot = await anchorFreshTimerOnSnapshotTx(
      client,
      await buildRoomSnapshotTx(client, room.id, params.participantId)
    );
    return { snapshot, message };
  });

  await broadcastRoomUpdate(code, {
    type: 'RTM_UPDATED',
    lotVersion: res.snapshot.room.lotVersion,
    message: res.message,
  });
  return res;
}

export async function adminControlAction(params: {
  roomCode: string;
  participantId: string;
  action: 'PAUSE' | 'RESUME' | 'SET_TIMER' | 'END_EARLY';
  bidTimerSeconds?: 5 | 10 | 15;
}): Promise<{ snapshot: RoomSnapshot; message: string }> {
  const code = params.roomCode.toUpperCase();
  const res = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      `${ROOM_SELECT_WITH_NOW} WHERE room_code = $1 FOR UPDATE`,
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    const dbNowMs = getRoomDbNowMs(room);

    if (room.admin_participant_id !== params.participantId) {
      throw new AuctionServiceError('Only the room admin can perform this action.', 403);
    }

    let message = '';
    let anchorDurationMs: number | null = null;

    if (params.action === 'PAUSE') {
      if (room.status !== 'ACTIVE' || room.is_paused) {
        throw new AuctionServiceError('Auction cannot be paused in its current state.');
      }
      const expiresMs = toMs(room.phase_expires_at) ?? dbNowMs;
      const remaining = Math.max(1000, expiresMs - dbNowMs);
      await client.query(
        `UPDATE rooms
         SET is_paused = TRUE,
             remaining_ms_on_pause = $1,
             lot_version = lot_version + 1,
             last_activity_at = NOW()
         WHERE id = $2`,
        [remaining, room.id]
      );
      message = 'Auction paused by admin.';
    } else if (params.action === 'RESUME') {
      if (room.status !== 'ACTIVE' || !room.is_paused) {
        throw new AuctionServiceError('Auction is not paused.');
      }
      const remaining = room.remaining_ms_on_pause ?? room.bid_timer_seconds * 1000;
      await client.query(
        `UPDATE rooms
         SET is_paused = FALSE,
             phase_started_at = clock_timestamp(),
             phase_expires_at = clock_timestamp() + ($1::int * INTERVAL '1 millisecond'),
             remaining_ms_on_pause = NULL,
             lot_version = lot_version + 1,
             last_activity_at = NOW()
         WHERE id = $2`,
        [remaining, room.id]
      );
      anchorDurationMs = remaining;
      message = 'Auction resumed.';
    } else if (params.action === 'SET_TIMER') {
      const nextSec = params.bidTimerSeconds;
      if (!nextSec || ![5, 10, 15].includes(nextSec)) {
        throw new AuctionServiceError('Bid timer must be 5, 10, or 15 seconds.');
      }
      // Safely apply new timer without resetting highest bid or current player!
      if (room.status === 'ACTIVE' && room.auction_phase === 'BIDDING' && !room.is_paused) {
        const expiresMs = toMs(room.phase_expires_at);
        const capMs = dbNowMs + nextSec * 1000;
        if (expiresMs && expiresMs > capMs) {
          await client.query(
            `UPDATE rooms
             SET bid_timer_seconds = $1,
                 phase_expires_at = clock_timestamp() + ($1::int * INTERVAL '1 second'),
                 lot_version = lot_version + 1,
                 last_activity_at = NOW()
             WHERE id = $2`,
            [nextSec, room.id]
          );
          anchorDurationMs = nextSec * 1000;
        } else {
          await client.query(
            `UPDATE rooms
             SET bid_timer_seconds = $1, lot_version = lot_version + 1, last_activity_at = NOW()
             WHERE id = $2`,
            [nextSec, room.id]
          );
        }
      } else {
        await client.query(
          `UPDATE rooms
           SET bid_timer_seconds = $1, lot_version = lot_version + 1, last_activity_at = NOW()
           WHERE id = $2`,
          [nextSec, room.id]
        );
      }
      message = `Bid countdown set to ${nextSec}s.`;
    } else if (params.action === 'END_EARLY') {
      if (room.status === 'COMPLETED') {
        throw new AuctionServiceError('Auction is already completed.');
      }

      // If ended during RETENTION, let AI teams lock their retentions first (never auto-fill human teams)
      if (room.status === 'RETENTION') {
        const aiTeamsOnly = await client.query<{
          id: string;
          franchise_id: string;
          ai_personality: AiPersonality | null;
        }>(
          'SELECT id, franchise_id, ai_personality FROM room_teams WHERE room_id = $1 AND is_ai = TRUE AND retentions_locked = FALSE',
          [room.id]
        );
        for (const ai of aiTeamsOnly.rows) {
          const eligRes = await client.query<{
            player_id: string;
            full_name: string;
            nationality: string;
            is_overseas: boolean;
            primary_role: PlayerRole;
            is_capped: boolean;
            contract_salary_lakhs: number;
            salary_status: 'verified' | 'reported' | 'estimated';
          }>(
            `SELECT ps.player_id, hp.full_name, hp.nationality, hp.is_overseas, hp.primary_role,
                    ps.is_capped, ps.contract_salary_lakhs, ps.salary_status
             FROM previous_season_squads ps
             JOIN historical_players hp ON hp.id = ps.player_id
             WHERE ps.auction_year = $1 AND ps.franchise_id = $2`,
            [room.season_year, ai.franchise_id]
          );
          const picked = selectAiRetentions({
            eligible: eligRes.rows.map((r) => ({
              playerId: r.player_id,
              fullName: r.full_name,
              nationality: r.nationality,
              isOverseas: r.is_overseas,
              primaryRole: r.primary_role,
              isCapped: r.is_capped,
              contractSalaryLakhs: r.contract_salary_lakhs,
              salaryStatus: r.salary_status,
            })),
            format: room.format,
            seasonYear: room.season_year,
            personality: ai.ai_personality ?? 'BALANCED',
          });
          await applyTeamRetentionsTx(
            client,
            room,
            ai.id,
            ai.franchise_id,
            picked.map((p) => p.playerId)
          );
        }
      }

      // Safely settle or cancel current active lot without erasing completed purchases
      if (room.status === 'ACTIVE') {
        if (room.current_bidder_team_id && room.current_bid_lakhs !== null) {
          await awardPlayerTx(
            client,
            room,
            room.current_bidder_team_id,
            room.current_bid_lakhs,
            'AUCTION',
            false
          );
        } else {
          await client.query(
            "UPDATE room_players SET status = 'UNSOLD' WHERE room_id = $1 AND status = 'CURRENT'",
            [room.id]
          );
        }
      }

      // Fill AI franchises round-robin up to min 18 (max 25, max 8 overseas), never human teams!
      const snap = await buildRoomSnapshotTx(client, room.id, params.participantId);
      const profile = getRuleProfile(room.format);
      const poolCursor = snap.queue.filter(
        (q) => q.status === 'AVAILABLE' || q.status === 'UNSOLD'
      );

      const aiTeams = snap.teams.filter((t) => t.isAi);
      const targetMin = profile.squadLimits.minPlayers;

      const assignFillPlayer = async (
        ai: (typeof aiTeams)[number],
        pick: { player: (typeof poolCursor)[number]; priceLakhs: number }
      ) => {
        const { player: p, priceLakhs: payPrice } = pick;
        await client.query(
          `UPDATE room_players
           SET status = 'SOLD', sold_to_team_id = $1, sold_price_lakhs = $2, acquired_via = 'AI_FILL'
           WHERE id = $3`,
          [ai.id, payPrice, p.id]
        );
        await client.query(
          `INSERT INTO team_squad_players (
             room_id, team_id, player_id, full_name, nationality, is_overseas,
             primary_role, is_capped, price_lakhs, acquired_via
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'AI_FILL')`,
          [
            room.id,
            ai.id,
            p.playerId,
            p.fullName,
            p.nationality,
            p.isOverseas,
            p.primaryRole,
            p.isCapped,
            payPrice,
          ]
        );
        await client.query(
          `UPDATE room_teams
           SET remaining_purse_lakhs = remaining_purse_lakhs - $1,
               spent_lakhs = spent_lakhs + $1,
               squad_count = squad_count + 1,
               overseas_count = overseas_count + $2
           WHERE id = $3`,
          [payPrice, p.isOverseas ? 1 : 0, ai.id]
        );

        ai.remainingPurseLakhs -= payPrice;
        ai.spentLakhs += payPrice;
        ai.squadCount += 1;
        if (p.isOverseas) ai.overseasCount += 1;
        ai.squad.push({
          id: `fill-${p.id}`,
          playerId: p.playerId,
          fullName: p.fullName,
          nationality: p.nationality,
          isOverseas: p.isOverseas,
          primaryRole: p.primaryRole,
          isCapped: p.isCapped,
          priceLakhs: payPrice,
          acquiredVia: 'AI_FILL',
        });

        const idx = poolCursor.findIndex((x) => x.id === p.id);
        if (idx >= 0) poolCursor.splice(idx, 1);
      };

      // Round-robin pass: prioritize AI teams furthest below min 18 and most constrained on overseas slots
      while (poolCursor.length > 0) {
        const needy = aiTeams
          .filter((t) => t.squadCount < targetMin)
          .sort((a, b) => {
            if (a.squadCount !== b.squadCount) return a.squadCount - b.squadCount;
            const aIndNeed = Math.max(
              0,
              targetMin - a.squadCount - (profile.squadLimits.maxOverseas - a.overseasCount)
            );
            const bIndNeed = Math.max(
              0,
              targetMin - b.squadCount - (profile.squadLimits.maxOverseas - b.overseasCount)
            );
            return bIndNeed - aIndNeed;
          });

        if (needy.length === 0) break;

        let madeProgress = false;
        for (const ai of needy) {
          const pick = pickBestAiEarlyEndPlayer({
            roomId: room.id,
            team: ai,
            allAiTeams: aiTeams,
            poolCursor,
            format: room.format,
          });
          if (pick) {
            await assignFillPlayer(ai, pick);
            madeProgress = true;
            break; // Re-sort by lowest squadCount after every pick
          }
        }
        if (!madeProgress) break;
      }

      await client.query(
        `UPDATE rooms
         SET status = 'COMPLETED',
             auction_phase = 'NONE',
             is_paused = FALSE,
             current_pool_entry_id = NULL,
             current_bid_lakhs = NULL,
             current_bidder_team_id = NULL,
             rtm_eligible_team_id = NULL,
             rtm_counter_bid_lakhs = NULL,
             phase_started_at = NULL,
             phase_expires_at = NULL,
             remaining_ms_on_pause = NULL,
             lot_version = lot_version + 1,
             last_activity_at = NOW()
         WHERE id = $1`,
        [room.id]
      );
      message = 'Auction ended early. Final squads generated.';
    }

    const rawSnap = await buildRoomSnapshotTx(client, room.id, params.participantId);
    const snapshot =
      anchorDurationMs !== null
        ? await anchorFreshTimerOnSnapshotTx(client, rawSnap, anchorDurationMs)
        : rawSnap;
    return { snapshot, message };
  });

  await broadcastRoomUpdate(code, {
    type: 'ADMIN_CONTROL',
    lotVersion: res.snapshot.room.lotVersion,
    message: res.message,
  });
  return res;
}

export async function saveAuctionToHistory(params: {
  roomCode: string;
  participantId: string;
}): Promise<{ historyId: string; snapshot: RoomSnapshot }> {
  const code = params.roomCode.toUpperCase();
  const result = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) throw new AuctionServiceError('Room not found.', 404);
    const room = roomRes.rows[0];
    if (room.admin_participant_id !== params.participantId) {
      throw new AuctionServiceError('Only the room admin can save results to Auction History.', 403);
    }
    if (room.status !== 'COMPLETED') {
      throw new AuctionServiceError('Auction must be completed before saving results.');
    }

    const snap = await buildRoomSnapshotTx(client, room.id, params.participantId);
    if (room.is_saved) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM saved_auction_history WHERE room_code = $1 ORDER BY saved_at DESC LIMIT 1',
        [room.room_code]
      );
      if (existing.rows.length > 0) {
        return { historyId: existing.rows[0].id, snapshot: snap };
      }
    }

    const minSquad = getRuleProfile(room.format).squadLimits.minPlayers;
    const totalSold = snap.queue.filter((q) => q.status === 'SOLD').length;
    const totalUnsold = snap.queue.filter((q) => q.status === 'UNSOLD').length;
    const totalPurchases = snap.teams.reduce((acc, t) => acc + t.squadCount, 0);
    const totalSpentLakhs = snap.teams.reduce((acc, t) => acc + t.spentLakhs, 0);

    const summary: SavedHistoryRecord['summary'] = {
      totalPlayersSold: totalSold,
      totalPlayersUnsold: totalUnsold,
      totalPurchases,
      totalSpentLakhs,
      humanParticipantsCount: snap.participants.length,
      aiFranchisesCount: snap.teams.filter((t) => t.isAi).length,
      participants: snap.participants.map((p) => {
        const t = snap.teams.find((tm) => tm.id === p.claimedTeamId);
        return {
          displayName: p.displayName,
          franchiseName: t?.displayName ?? 'Unassigned',
          shortCode: t?.shortCode ?? '—',
          isAdmin: p.isAdmin,
        };
      }),
      franchises: snap.teams.map((t) => ({
        franchiseId: t.franchiseId,
        displayName: t.displayName,
        shortCode: t.shortCode,
        ownerLabel: t.ownerName,
        isAi: t.isAi,
        spentLakhs: t.spentLakhs,
        remainingPurseLakhs: t.remainingPurseLakhs,
        squadSize: t.squadCount,
        overseasCount: t.overseasCount,
        meetsMinimumSquad: t.squadCount >= minSquad,
        squad: t.squad.map((s) => ({
          playerId: s.playerId,
          fullName: s.fullName,
          primaryRole: s.primaryRole,
          isOverseas: s.isOverseas,
          priceLakhs: s.priceLakhs,
          acquiredVia: s.acquiredVia,
        })),
      })),
    };

    const histRes = await client.query<{ id: string }>(
      `INSERT INTO saved_auction_history (room_code, season_year, format, saved_by_name, summary_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING id`,
      [room.room_code, room.season_year, room.format, snap.me.displayName, JSON.stringify(summary)]
    );

    await client.query('UPDATE rooms SET is_saved = TRUE, last_activity_at = NOW() WHERE id = $1', [
      room.id,
    ]);

    const updatedSnap = await buildRoomSnapshotTx(client, room.id, params.participantId);
    return { historyId: histRes.rows[0].id, snapshot: updatedSnap };
  });

  await broadcastRoomUpdate(code, { type: 'AUCTION_SAVED' });
  return result;
}

export async function closeUnsavedRoom(params: {
  roomCode: string;
  participantId: string;
}): Promise<{ deleted: boolean }> {
  const code = params.roomCode.toUpperCase();
  const deleted = await runInTransaction(async (client) => {
    const roomRes = await client.query<RoomRow>(
      'SELECT * FROM rooms WHERE room_code = $1 FOR UPDATE',
      [code]
    );
    if (roomRes.rows.length === 0) return true;
    const room = roomRes.rows[0];
    if (room.admin_participant_id !== params.participantId) {
      throw new AuctionServiceError('Only the room admin can close this room.', 403);
    }
    if (!room.is_saved) {
      await client.query('DELETE FROM rooms WHERE id = $1', [room.id]);
      return true;
    }
    return false;
  });

  await broadcastRoomUpdate(code, { type: 'ROOM_CLOSED', deleted });
  return { deleted };
}

export async function listSavedAuctionHistory(): Promise<SavedHistoryRecord[]> {
  await ensureHistoricalDataSeeded();
  const res = await dbQuery<{
    id: string;
    room_code: string;
    season_year: number;
    format: AuctionFormat;
    saved_at: string | Date;
    saved_by_name: string;
    summary_json: SavedHistoryRecord['summary'] | string;
  }>('SELECT * FROM saved_auction_history ORDER BY saved_at DESC LIMIT 100');

  return res.rows.map((r) => ({
    id: r.id,
    roomCode: r.room_code,
    seasonYear: r.season_year,
    format: r.format,
    savedAt: r.saved_at instanceof Date ? r.saved_at.toISOString() : String(r.saved_at),
    savedByName: r.saved_by_name,
    summary: typeof r.summary_json === 'string' ? JSON.parse(r.summary_json) : r.summary_json,
  }));
}

export async function getSavedHistoryById(id: string): Promise<SavedHistoryRecord | null> {
  await ensureHistoricalDataSeeded();
  const res = await dbQuery<{
    id: string;
    room_code: string;
    season_year: number;
    format: AuctionFormat;
    saved_at: string | Date;
    saved_by_name: string;
    summary_json: SavedHistoryRecord['summary'] | string;
  }>('SELECT * FROM saved_auction_history WHERE id = $1', [id]);
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: r.id,
    roomCode: r.room_code,
    seasonYear: r.season_year,
    format: r.format,
    savedAt: r.saved_at instanceof Date ? r.saved_at.toISOString() : String(r.saved_at),
    savedByName: r.saved_by_name,
    summary: typeof r.summary_json === 'string' ? JSON.parse(r.summary_json) : r.summary_json,
  };
}

export async function recordHeartbeat(roomCode: string, participantId: string): Promise<void> {
  const code = roomCode.toUpperCase();
  await dbQuery(
    `UPDATE room_participants
     SET last_heartbeat_at = NOW(), is_connected = TRUE
     WHERE id = $1`,
    [participantId]
  );
  await dbQuery(
    `UPDATE rooms
     SET last_activity_at = NOW(), expires_at = NOW() + INTERVAL '4 hours'
     WHERE room_code = $1`,
    [code]
  );
}
