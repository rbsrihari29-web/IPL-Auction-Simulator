import { getRuleProfile, type AuctionFormat } from '@/config/auction-rules';
import {
  getBidIncrementLakhs,
  getNextLegalBidLakhs,
  validateTeamPurchaseEligibility,
} from '@/lib/rules-engine';
import type {
  AiPersonality,
  PlayerRole,
  PreviousSquadEligiblePlayerDTO,
  RoomPlayerDTO,
  RoomTeamDTO,
} from '@/types/auction';

const PERSONALITIES: AiPersonality[] = [
  'CONSERVATIVE',
  'AGGRESSIVE',
  'BALANCED',
  'SPECIALIST',
  'OPPORTUNISTIC',
];

const TARGET_ROLE_QUOTAS: Record<PlayerRole, { min: number; ideal: number; max: number }> = {
  Batter: { min: 5, ideal: 6, max: 7 },
  Bowler: { min: 5, ideal: 6, max: 7 },
  'All-Rounder': { min: 3, ideal: 5, max: 6 },
  Wicketkeeper: { min: 2, ideal: 3, max: 4 },
};

export function assignAiPersonality(index: number): AiPersonality {
  return PERSONALITIES[index % PERSONALITIES.length];
}

/**
 * Deterministic hash in [0, 1) from string seed so AI decisions are reproducible
 * and do not inspect real-world future auction prices.
 */
function deterministicUnit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function roundToBidStep(lakhs: number): number {
  return Math.max(0, Math.floor(lakhs / 5) * 5);
}

function countRoles(team: RoomTeamDTO): Record<PlayerRole, number> {
  const counts: Record<PlayerRole, number> = {
    Batter: 0,
    Bowler: 0,
    'All-Rounder': 0,
    Wicketkeeper: 0,
  };
  for (const p of team.squad) {
    counts[p.primaryRole] = (counts[p.primaryRole] ?? 0) + 1;
  }
  return counts;
}

/**
 * Compute maximum safe spend for a single player after reserving ₹30L per
 * remaining mandatory squad slot (min 18 players).
 */
export function computeSafeMaxSpendLakhs(
  team: RoomTeamDTO,
  format: AuctionFormat
): number {
  const limits = getRuleProfile(format).squadLimits;
  if (team.squadCount >= limits.maxPlayers) return 0;
  const remainingNeededToMin = Math.max(0, limits.minPlayers - (team.squadCount + 1));
  const minReservePerSlotLakhs = 30;
  const reserved = remainingNeededToMin * minReservePerSlotLakhs;
  return Math.max(0, team.remainingPurseLakhs - reserved);
}

/**
 * Estimate a strategically sensible maximum valuation (in INR Lakhs) for a player
 * based ONLY on information visible to all participants (base price, role, capped/marquee,
 * nationality, remaining similar players in pool, team gaps, purse, and personality).
 */
export function estimateAiMaxValuationLakhs(params: {
  roomId: string;
  team: RoomTeamDTO;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  format: AuctionFormat;
}): number {
  const { roomId, team, player, remainingPool, format } = params;
  const limits = getRuleProfile(format).squadLimits;

  // Hard eligibility gates
  if (team.squadCount >= limits.maxPlayers) return 0;
  if (player.isOverseas && team.overseasCount >= limits.maxOverseas) return 0;

  const safeBudget = computeSafeMaxSpendLakhs(team, format);
  if (safeBudget < player.basePriceLakhs) return 0;

  const roleCounts = countRoles(team);
  const currentRoleCount = roleCounts[player.primaryRole] ?? 0;
  const quota = TARGET_ROLE_QUOTAS[player.primaryRole];

  let missingMinOtherRoles = 0;
  for (const role of ['Batter', 'Bowler', 'All-Rounder', 'Wicketkeeper'] as const) {
    if (role === player.primaryRole) continue;
    missingMinOtherRoles += Math.max(0, TARGET_ROLE_QUOTAS[role].min - (roleCounts[role] ?? 0));
  }

  const remainingSlotsMax = limits.maxPlayers - team.squadCount;
  const emergencyLowPool =
    team.squadCount < limits.minPlayers &&
    remainingPool.length <= (limits.minPlayers - team.squadCount) * 2;

  // Hard role-balance caps: never hoard one role past max, and always preserve slots for missing roles
  if (currentRoleCount >= quota.max && !emergencyLowPool) {
    return 0;
  }
  if (currentRoleCount >= quota.min && remainingSlotsMax - 1 < missingMinOtherRoles && !emergencyLowPool) {
    return 0;
  }
  if (
    currentRoleCount >= quota.ideal &&
    missingMinOtherRoles >= 2 &&
    !player.isMarquee &&
    !emergencyLowPool
  ) {
    return 0;
  }

  // Reserve reasonable budget for missing mandatory roles so teams stay balanced across the auction
  const extraReserveForMissingRoles =
    missingMinOtherRoles > 0 && currentRoleCount >= quota.min ? missingMinOtherRoles * 100 : 0;
  const effectiveMaxSpend =
    team.remainingPurseLakhs > player.basePriceLakhs + extraReserveForMissingRoles
      ? Math.min(safeBudget, team.remainingPurseLakhs - extraReserveForMissingRoles)
      : safeBudget;

  // Count remaining available players in same role for scarcity check
  const remainingSameRole = remainingPool.filter(
    (p) =>
      p.status === 'AVAILABLE' &&
      p.primaryRole === player.primaryRole &&
      (!p.isOverseas || team.overseasCount < limits.maxOverseas)
  ).length;

  // 1. Anchored base valuation tier (prevents ₹25 Cr absurd bids on ₹30L uncapped players)
  let tierAnchorLakhs: number;
  if (player.isMarquee) {
    tierAnchorLakhs = Math.max(player.basePriceLakhs * 4.5, 950);
  } else if (player.basePriceLakhs >= 200) {
    tierAnchorLakhs = 720;
  } else if (player.basePriceLakhs >= 150) {
    tierAnchorLakhs = 540;
  } else if (player.basePriceLakhs >= 100) {
    tierAnchorLakhs = 380;
  } else if (player.basePriceLakhs >= 75) {
    tierAnchorLakhs = 260;
  } else if (player.basePriceLakhs >= 50) {
    tierAnchorLakhs = player.isCapped ? 220 : 140;
  } else {
    // ₹20L - ₹40L base price players
    tierAnchorLakhs = player.isCapped ? 150 : 95;
  }

  // 2. Role need multiplier
  let roleNeedMultiplier = 1.0;
  if (currentRoleCount === 0) {
    roleNeedMultiplier = 1.4;
  } else if (currentRoleCount < quota.min) {
    roleNeedMultiplier = 1.25;
  } else if (currentRoleCount < quota.ideal) {
    roleNeedMultiplier = 0.9;
  } else if (currentRoleCount < quota.max) {
    roleNeedMultiplier = 0.55;
  } else {
    roleNeedMultiplier = 0.35;
  }

  // Scarcity boost when few comparable players remain and team still needs this role
  if (currentRoleCount < quota.min && remainingSameRole <= 4) {
    roleNeedMultiplier *= 1.2;
  }

  // Overseas slot conservation: if team has <= 2 overseas slots left, value overseas picks carefully
  if (player.isOverseas && limits.maxOverseas - team.overseasCount <= 2 && !player.isMarquee && player.basePriceLakhs < 100) {
    roleNeedMultiplier *= 0.75;
  }

  // 3. Personality adjustment
  const personality = team.aiPersonality ?? 'BALANCED';
  let personalityFactor = 1.0;
  switch (personality) {
    case 'CONSERVATIVE':
      personalityFactor = player.isMarquee ? 0.85 : 0.82;
      break;
    case 'AGGRESSIVE':
      personalityFactor = player.isMarquee || player.basePriceLakhs >= 150 ? 1.32 : 0.95;
      break;
    case 'SPECIALIST':
      personalityFactor =
        (player.primaryRole === 'Wicketkeeper' || player.primaryRole === 'All-Rounder') &&
        currentRoleCount < quota.ideal
          ? 1.28
          : 0.9;
      break;
    case 'OPPORTUNISTIC':
      personalityFactor = player.basePriceLakhs <= 75 ? 1.05 : 0.78;
      break;
    case 'BALANCED':
    default:
      personalityFactor = 1.0;
      break;
  }

  // 4. Purse pacing factor relative to remaining slots needed to reach 18
  const slotsLeftToMin = Math.max(1, limits.minPlayers - team.squadCount);
  const avgPursePerSlot = team.remainingPurseLakhs / slotsLeftToMin;
  const pacingScale = Math.min(1.35, Math.max(0.55, avgPursePerSlot / 750));

  // 5. Controlled deterministic variation (±15%) and strategic skip chance
  const u = deterministicUnit(`${roomId}:${team.id}:${player.playerId}`);
  const interestRoll = deterministicUnit(`interest:${roomId}:${team.id}:${player.playerId}`);

  // Teams shouldn't bid on every single player
  if (!player.isMarquee && currentRoleCount >= quota.min && interestRoll < 0.35) {
    return 0;
  }
  if (personality === 'OPPORTUNISTIC' && player.basePriceLakhs >= 150 && interestRoll < 0.45) {
    return 0;
  }

  const jitter = 0.85 + u * 0.3;
  const rawMax = tierAnchorLakhs * roleNeedMultiplier * personalityFactor * pacingScale * jitter;
  const bounded = Math.min(effectiveMaxSpend, roundToBidStep(rawMax));

  // Must at least cover base price to enter
  if (bounded < player.basePriceLakhs) return 0;
  return bounded;
}

/**
 * Choose whether an AI team should place the next bid during a live human-active lot.
 * Returns the team that wants to bid next, or null if no AI wants to bid at nextBidLakhs.
 */
export function pickNextAiBidder(params: {
  roomId: string;
  teams: RoomTeamDTO[];
  skippedTeamIds: Set<string>;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  currentBidLakhs: number | null;
  currentBidderTeamId: string | null;
  format: AuctionFormat;
}): { team: RoomTeamDTO; bidLakhs: number } | null {
  const nextBid = getNextLegalBidLakhs(
    params.currentBidLakhs,
    params.player.basePriceLakhs,
    params.format
  );

  const candidates: Array<{ team: RoomTeamDTO; surplus: number }> = [];

  for (const team of params.teams) {
    if (!team.isAi) continue;
    if (team.id === params.currentBidderTeamId) continue;
    if (params.skippedTeamIds.has(team.id)) continue;

    const eligibility = validateTeamPurchaseEligibility(
      team,
      { isOverseas: params.player.isOverseas },
      nextBid,
      params.format
    );
    if (!eligibility.ok) continue;

    const maxVal = estimateAiMaxValuationLakhs({
      roomId: params.roomId,
      team,
      player: params.player,
      remainingPool: params.remainingPool,
      format: params.format,
    });

    if (maxVal >= nextBid) {
      candidates.push({ team, surplus: maxVal - nextBid });
    }
  }

  if (candidates.length === 0) return null;

  // Highest surplus team bids first
  candidates.sort((a, b) => b.surplus - a.surplus);
  return { team: candidates[0].team, bidLakhs: nextBid };
}

/**
 * Prompt resolution when all human participants have skipped the current lot.
 * Avoids slow AI-vs-AI bidding loops while producing a realistic clearing price.
 */
export function resolveAiOnlyLot(params: {
  roomId: string;
  teams: RoomTeamDTO[];
  skippedTeamIds: Set<string>;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  currentBidLakhs: number | null;
  currentBidderTeamId: string | null;
  format: AuctionFormat;
}): { winnerTeamId: string; finalPriceLakhs: number } | null {
  const minRequiredBid = getNextLegalBidLakhs(
    params.currentBidLakhs,
    params.player.basePriceLakhs,
    params.format
  );

  const interested: Array<{ team: RoomTeamDTO; maxVal: number }> = [];

  for (const team of params.teams) {
    if (!team.isAi) continue;
    if (params.skippedTeamIds.has(team.id)) continue;

    const maxVal = estimateAiMaxValuationLakhs({
      roomId: params.roomId,
      team,
      player: params.player,
      remainingPool: params.remainingPool,
      format: params.format,
    });

    const minNeeded =
      team.id === params.currentBidderTeamId
        ? (params.currentBidLakhs ?? params.player.basePriceLakhs)
        : minRequiredBid;

    const eligibility = validateTeamPurchaseEligibility(
      team,
      { isOverseas: params.player.isOverseas },
      minNeeded,
      params.format
    );
    if (!eligibility.ok) continue;

    if (maxVal >= minNeeded) {
      interested.push({ team, maxVal });
    }
  }

  // If current highest bidder is already an AI and nobody else can top currentBid, current AI wins!
  const currentBidderIsAi =
    params.currentBidderTeamId &&
    params.teams.find((t) => t.id === params.currentBidderTeamId)?.isAi;

  if (interested.length === 0) {
    if (currentBidderIsAi && params.currentBidderTeamId && params.currentBidLakhs !== null) {
      return {
        winnerTeamId: params.currentBidderTeamId,
        finalPriceLakhs: params.currentBidLakhs,
      };
    }
    return null;
  }

  interested.sort((a, b) => b.maxVal - a.maxVal);
  const top = interested[0];

  if (interested.length === 1) {
    const price =
      top.team.id === params.currentBidderTeamId && params.currentBidLakhs !== null
        ? params.currentBidLakhs
        : minRequiredBid;
    return { winnerTeamId: top.team.id, finalPriceLakhs: price };
  }

  // Second-price clearing: winner pays one legal increment above runner-up's max valuation,
  // capped at winner's own max valuation and never below minRequiredBid.
  const second = interested[1];
  const step = getBidIncrementLakhs(second.maxVal, params.format);
  let clearing = Math.min(top.maxVal, second.maxVal + step);
  clearing = Math.max(clearing, minRequiredBid);
  clearing = roundToBidStep(clearing);

  // Re-verify eligibility at final clearing price
  const finalCheck = validateTeamPurchaseEligibility(
    top.team,
    { isOverseas: params.player.isOverseas },
    clearing,
    params.format
  );
  if (!finalCheck.ok) {
    return {
      winnerTeamId: top.team.id,
      finalPriceLakhs: Math.min(top.team.remainingPurseLakhs, minRequiredBid),
    };
  }

  return { winnerTeamId: top.team.id, finalPriceLakhs: clearing };
}

/**
 * AI decision for Step 1 of RTM ("Do you want to exercise RTM?").
 */
export function decideAiRtmAsk(params: {
  roomId: string;
  team: RoomTeamDTO;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  currentBidLakhs: number;
  format: AuctionFormat;
}): boolean {
  const maxVal = estimateAiMaxValuationLakhs({
    roomId: params.roomId,
    team: params.team,
    player: params.player,
    remainingPool: params.remainingPool,
    format: params.format,
  });
  return maxVal >= params.currentBidLakhs;
}

/**
 * AI decision for Step 2 of RTM (Team B counter-bid). Returns new counter-bid or null if declining to raise.
 */
export function decideAiRtmCounterBid(params: {
  roomId: string;
  team: RoomTeamDTO;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  currentBidLakhs: number;
  format: AuctionFormat;
}): number | null {
  const minRaise = getNextLegalBidLakhs(
    params.currentBidLakhs,
    params.currentBidLakhs,
    params.format
  );
  const maxVal = estimateAiMaxValuationLakhs({
    roomId: params.roomId,
    team: params.team,
    player: params.player,
    remainingPool: params.remainingPool,
    format: params.format,
  });
  if (maxVal < minRaise) return null;

  // Raise strategically up to ~75% of remaining headroom, aligned to 5L
  const headroom = maxVal - minRaise;
  const target = roundToBidStep(minRaise + headroom * 0.55);
  const finalCounter = Math.max(minRaise, Math.min(maxVal, target));
  const check = validateTeamPurchaseEligibility(
    params.team,
    { isOverseas: params.player.isOverseas },
    finalCounter,
    params.format
  );
  return check.ok ? finalCounter : null;
}

/**
 * AI decision for Step 3 of RTM ("Match the counter-bid?").
 */
export function decideAiRtmFinalMatch(params: {
  roomId: string;
  team: RoomTeamDTO;
  player: RoomPlayerDTO;
  remainingPool: RoomPlayerDTO[];
  counterBidLakhs: number;
  format: AuctionFormat;
}): boolean {
  const maxVal = estimateAiMaxValuationLakhs({
    roomId: params.roomId,
    team: params.team,
    player: params.player,
    remainingPool: params.remainingPool,
    format: params.format,
  });
  // Slight loyalty bias (+10%) for matching an RTM
  return maxVal * 1.1 >= params.counterBidLakhs;
}

/**
 * Select sensible pre-auction retentions for an AI-controlled franchise.
 */
export function selectAiRetentions(params: {
  eligible: PreviousSquadEligiblePlayerDTO[];
  format: AuctionFormat;
  seasonYear: number;
  personality: AiPersonality;
}): PreviousSquadEligiblePlayerDTO[] {
  if (params.seasonYear === 2008 || params.eligible.length === 0) return [];

  const profile = getRuleProfile(params.format);
  const limits = profile.squadLimits;

  // Score each eligible player without seeing future auction outcomes:
  // prefer capped players, all-rounders/wicketkeepers, and reasonable contract value
  const scored = [...params.eligible].map((p) => {
    let score = p.isCapped ? 50 : 25;
    if (p.primaryRole === 'All-Rounder' || p.primaryRole === 'Wicketkeeper') score += 12;
    if (p.contractSalaryLakhs >= 1000) score += 20;
    else if (p.contractSalaryLakhs >= 600) score += 10;
    if (p.isOverseas) score -= 5; // preserve overseas flexibility
    return { player: p, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const picked: PreviousSquadEligiblePlayerDTO[] = [];
  let cappedCount = 0;
  let uncappedCount = 0;
  let overseasCount = 0;
  let totalDeduction = 0;

  const targetCount =
    params.format === 'MEGA'
      ? params.personality === 'CONSERVATIVE'
        ? 3
        : 4
      : Math.min(14, Math.max(8, Math.floor(params.eligible.length * 0.6)));

  for (const { player } of scored) {
    if (picked.length >= targetCount) break;
    if (picked.length >= limits.maxPlayers) break;
    if (player.isOverseas && overseasCount >= limits.maxOverseas) continue;
    // Leave enough overseas flexibility for auction picks in Mini
    if (params.format === 'MINI' && player.isOverseas && overseasCount >= 5) continue;

    if (params.format === 'MEGA') {
      const maxTotal = profile.retention.maxTotalRetentionPlusRtm ?? 6;
      const maxCapped = profile.retention.maxCapped ?? 5;
      const maxUncapped = profile.retention.maxUncapped ?? 2;
      if (picked.length >= maxTotal) break;
      if (player.isCapped && cappedCount >= maxCapped) continue;
      if (!player.isCapped && uncappedCount >= maxUncapped) continue;

      const slabs = profile.retention.cappedDeductionSlabsLakhs ?? [1800, 1400, 1100, 1800, 1400];
      const cost = player.isCapped
        ? (slabs[cappedCount] ?? 1400)
        : (profile.retention.uncappedDeductionLakhs ?? 400);

      if (totalDeduction + cost > profile.startingPurseLakhs * 0.6) continue;
      totalDeduction += cost;
    } else {
      const cost = player.contractSalaryLakhs;
      // In Mini, keep at least ₹1 Cr per remaining slot to reach 18 (min ₹12 Cr)
      const slotsAfterTo18 = Math.max(0, limits.minPlayers - (picked.length + 1));
      const minPurseForAuction = Math.max(1000, slotsAfterTo18 * 100);
      if (cost > 1800 && params.personality === 'CONSERVATIVE') continue;
      if (totalDeduction + cost > profile.startingPurseLakhs - minPurseForAuction) continue;
      totalDeduction += cost;
    }

    picked.push(player);
    if (player.isCapped) cappedCount++;
    else uncappedCount++;
    if (player.isOverseas) overseasCount++;
  }

  return picked;
}

/**
 * Pick the smartest next player for an AI team during Early Auction End squad completion.
 * Balances Indian/Overseas scarcity across all AI teams, respects role quotas,
 * and reserves purse for remaining slots to reach the 18-player minimum.
 */
export function pickBestAiEarlyEndPlayer(params: {
  roomId: string;
  team: RoomTeamDTO;
  allAiTeams: RoomTeamDTO[];
  poolCursor: RoomPlayerDTO[];
  format: AuctionFormat;
}): { player: RoomPlayerDTO; priceLakhs: number } | null {
  const { team, allAiTeams, poolCursor, format } = params;
  const limits = getRuleProfile(format).squadLimits;

  if (team.squadCount >= limits.maxPlayers) return null;

  const slotsNeededToMin = Math.max(1, limits.minPlayers - team.squadCount);
  const slotsAfter = Math.max(0, slotsNeededToMin - 1);
  const ovSlotsLeft = Math.max(0, limits.maxOverseas - team.overseasCount);

  const totalIndianInPool = poolCursor.filter((p) => !p.isOverseas).length;
  const totalIndianRequiredByAi = allAiTeams.reduce((acc, t) => {
    const need = Math.max(0, limits.minPlayers - t.squadCount);
    const ovRoom = Math.max(0, limits.maxOverseas - t.overseasCount);
    return acc + Math.max(0, need - ovRoom);
  }, 0);
  const indianScarce = totalIndianInPool <= totalIndianRequiredByAi + 6;

  const roleCounts = countRoles(team);
  const minReservePerSlot = 20;
  const remainingSlotsMax = limits.maxPlayers - team.squadCount;

  let candidates: Array<{ player: RoomPlayerDTO; score: number }> = [];

  for (const p of poolCursor) {
    const check = validateTeamPurchaseEligibility(
      team,
      { isOverseas: p.isOverseas },
      p.basePriceLakhs,
      format
    );
    if (!check.ok) continue;
    // Keep at least ₹20L per remaining mandatory slot
    if (team.remainingPurseLakhs - p.basePriceLakhs < slotsAfter * minReservePerSlot) {
      continue;
    }

    let missingOtherRoles = 0;
    for (const role of ['Batter', 'Bowler', 'All-Rounder', 'Wicketkeeper'] as const) {
      if (role === p.primaryRole) continue;
      missingOtherRoles += Math.max(0, TARGET_ROLE_QUOTAS[role].min - (roleCounts[role] ?? 0));
    }

    let score = 0;

    // 1. Strong role balance priority
    const rc = roleCounts[p.primaryRole] ?? 0;
    const quota = TARGET_ROLE_QUOTAS[p.primaryRole];
    if (rc === 0) score += 130;
    else if (rc < quota.min) score += 90;
    else if (rc < quota.ideal) score += 30;
    else if (rc >= quota.max) score -= 140;

    if (rc >= quota.min && remainingSlotsMax - 1 < missingOtherRoles) {
      score -= 180;
    }

    // 2. Nationality allocation: if Indian players are scarce & team has overseas room, pick overseas!
    if (p.isOverseas && ovSlotsLeft > 0 && indianScarce) {
      score += 55;
    } else if (!p.isOverseas && ovSlotsLeft === 0) {
      score += 40;
    } else if (!p.isOverseas && indianScarce && ovSlotsLeft > 0) {
      score -= 20;
    }

    // 3. Budget efficiency: prefer affordable players when many slots remain
    const avgBudgetPerSlot = team.remainingPurseLakhs / slotsNeededToMin;
    if (p.basePriceLakhs <= avgBudgetPerSlot * 0.65) {
      score += 18;
    } else if (p.basePriceLakhs > avgBudgetPerSlot * 1.4 && slotsNeededToMin > 3) {
      score -= 35;
    }

    // 4. Quality tie-breaker
    if (p.isMarquee) score += 16;
    if (p.isCapped) score += 10;

    candidates.push({ player: p, score });
  }

  // Fallback: if budget reserve excluded everyone, pick cheapest eligible player <= remainingPurseLakhs
  if (candidates.length === 0) {
    const fallback = poolCursor
      .filter(
        (p) =>
          validateTeamPurchaseEligibility(team, { isOverseas: p.isOverseas }, p.basePriceLakhs, format)
            .ok
      )
      .sort((a, b) => a.basePriceLakhs - b.basePriceLakhs);
    if (fallback.length === 0) return null;
    candidates = [{ player: fallback[0], score: 0 }];
  }

  candidates.sort((a, b) => b.score - a.score || a.player.basePriceLakhs - b.player.basePriceLakhs);
  const chosen = candidates[0].player;

  // Determine a fair purchase price (base price, or slight bump for marquee if healthy purse)
  const safeBudget = computeSafeMaxSpendLakhs(team, format);
  let payPrice = chosen.basePriceLakhs;
  if (chosen.isMarquee && safeBudget >= chosen.basePriceLakhs * 3 && slotsNeededToMin <= 10) {
    payPrice = Math.min(safeBudget, roundToBidStep(chosen.basePriceLakhs * 2));
  }
  payPrice = Math.max(chosen.basePriceLakhs, Math.min(team.remainingPurseLakhs, payPrice));

  return { player: chosen, priceLakhs: payPrice };
}
