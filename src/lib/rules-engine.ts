import {
  getRuleProfile,
  type AuctionFormat,
  type BidIncrementTier,
} from '@/config/auction-rules';
import { formatLakhs } from '@/lib/money';

export function getBidIncrementLakhs(
  currentBidLakhs: number,
  format: AuctionFormat
): number {
  const profile = getRuleProfile(format);
  const tier: BidIncrementTier | undefined = profile.bidIncrements.find(
    (t) =>
      currentBidLakhs >= t.minLakhs &&
      (t.maxLakhsExclusive === null || currentBidLakhs < t.maxLakhsExclusive)
  );
  return tier ? tier.incrementLakhs : 25;
}

export function getNextLegalBidLakhs(
  currentBidLakhs: number | null,
  basePriceLakhs: number,
  format: AuctionFormat
): number {
  if (currentBidLakhs === null) {
    return basePriceLakhs;
  }
  return currentBidLakhs + getBidIncrementLakhs(currentBidLakhs, format);
}

export function isValidManualCounterBid(
  counterBidLakhs: number,
  currentHighestBidLakhs: number,
  teamRemainingPurseLakhs: number,
  format: AuctionFormat
): { ok: true } | { ok: false; reason: string } {
  if (!Number.isInteger(counterBidLakhs) || counterBidLakhs <= 0) {
    return { ok: false, reason: 'Counter-bid must be a positive amount.' };
  }
  const minRequired = getNextLegalBidLakhs(currentHighestBidLakhs, currentHighestBidLakhs, format);
  if (counterBidLakhs < minRequired) {
    return {
      ok: false,
      reason: `Counter-bid must be at least ${formatLakhs(minRequired)} (next legal increment above ${formatLakhs(currentHighestBidLakhs)}).`,
    };
  }
  if (counterBidLakhs % 5 !== 0) {
    return { ok: false, reason: 'Counter-bid must be in multiples of ₹5 Lakh.' };
  }
  if (counterBidLakhs > teamRemainingPurseLakhs) {
    return {
      ok: false,
      reason: `Insufficient purse (${formatLakhs(teamRemainingPurseLakhs)} remaining).`,
    };
  }
  return { ok: true };
}

export interface TeamConstraintInput {
  remainingPurseLakhs: number;
  squadCount: number;
  overseasCount: number;
}

export interface PlayerConstraintInput {
  isOverseas: boolean;
}

export function validateTeamPurchaseEligibility(
  team: TeamConstraintInput,
  player: PlayerConstraintInput,
  amountLakhs: number,
  format: AuctionFormat
): { ok: true } | { ok: false; reason: string } {
  const limits = getRuleProfile(format).squadLimits;

  if (team.squadCount >= limits.maxPlayers) {
    return {
      ok: false,
      reason: `Squad limit reached (${limits.maxPlayers}/${limits.maxPlayers} players).`,
    };
  }
  if (player.isOverseas && team.overseasCount >= limits.maxOverseas) {
    return {
      ok: false,
      reason: `Overseas limit reached (${limits.maxOverseas}/${limits.maxOverseas} overseas players).`,
    };
  }
  if (amountLakhs > team.remainingPurseLakhs) {
    return {
      ok: false,
      reason: `Insufficient purse (${formatLakhs(team.remainingPurseLakhs)} remaining; requires ${formatLakhs(amountLakhs)}).`,
    };
  }
  return { ok: true };
}

export interface RetentionSelectionInput {
  playerId: string;
  isCapped: boolean;
  isOverseas: boolean;
  contractSalaryLakhs: number;
  salaryStatus: 'verified' | 'reported' | 'estimated';
}

export interface ComputedRetentionItem {
  playerId: string;
  isCapped: boolean;
  retentionSlot: number | null;
  deductionLakhs: number;
  salaryStatus: string;
}

export interface RetentionValidationResult {
  ok: true;
  items: ComputedRetentionItem[];
  totalDeductionLakhs: number;
  remainingPurseLakhs: number;
  rtmCardsTotal: number;
}

export function validateAndComputeRetentions(
  selections: RetentionSelectionInput[],
  format: AuctionFormat,
  seasonYear: number
): RetentionValidationResult | { ok: false; reason: string } {
  if (seasonYear === 2008 && selections.length > 0) {
    return {
      ok: false,
      reason: 'No previous IPL season exists for 2008; retentions are unavailable.',
    };
  }

  const profile = getRuleProfile(format);
  const policy = profile.retention;
  const limits = profile.squadLimits;

  // Deduplicate check
  const seenIds = new Set<string>();
  for (const s of selections) {
    if (seenIds.has(s.playerId)) {
      return { ok: false, reason: 'Duplicate player in retention selection.' };
    }
    seenIds.add(s.playerId);
  }

  if (selections.length > limits.maxPlayers) {
    return {
      ok: false,
      reason: `Cannot retain more than ${limits.maxPlayers} players.`,
    };
  }

  const overseasCount = selections.filter((s) => s.isOverseas).length;
  if (overseasCount > limits.maxOverseas) {
    return {
      ok: false,
      reason: `Cannot retain more than ${limits.maxOverseas} overseas players.`,
    };
  }

  const capped = selections.filter((s) => s.isCapped);
  const uncapped = selections.filter((s) => !s.isCapped);

  if (policy.maxTotalRetentionPlusRtm !== null && selections.length > policy.maxTotalRetentionPlusRtm) {
    return {
      ok: false,
      reason: `${profile.displayName} allows at most ${policy.maxTotalRetentionPlusRtm} total retentions.`,
    };
  }
  if (policy.maxCapped !== null && capped.length > policy.maxCapped) {
    return {
      ok: false,
      reason: `${profile.displayName} allows at most ${policy.maxCapped} capped retentions.`,
    };
  }
  if (policy.maxUncapped !== null && uncapped.length > policy.maxUncapped) {
    return {
      ok: false,
      reason: `${profile.displayName} allows at most ${policy.maxUncapped} uncapped retentions.`,
    };
  }

  const items: ComputedRetentionItem[] = [];
  let totalDeductionLakhs = 0;

  if (policy.usePreviousContractSalary) {
    // Mini Auction: use previous contract salary (or documented estimate), charged once
    for (const s of selections) {
      const deduction = Math.max(0, Math.round(s.contractSalaryLakhs));
      totalDeductionLakhs += deduction;
      items.push({
        playerId: s.playerId,
        isCapped: s.isCapped,
        retentionSlot: null,
        deductionLakhs: deduction,
        salaryStatus: s.salaryStatus,
      });
    }
  } else {
    // Mega Auction: apply verified capped slabs & fixed uncapped deduction
    const slabs = policy.cappedDeductionSlabsLakhs ?? [1800, 1400, 1100, 1800, 1400];
    const uncappedCost = policy.uncappedDeductionLakhs ?? 400;

    capped.forEach((s, idx) => {
      const deduction = slabs[idx] ?? slabs[slabs.length - 1];
      totalDeductionLakhs += deduction;
      items.push({
        playerId: s.playerId,
        isCapped: true,
        retentionSlot: idx + 1,
        deductionLakhs: deduction,
        salaryStatus: 'mega_slab',
      });
    });

    uncapped.forEach((s) => {
      totalDeductionLakhs += uncappedCost;
      items.push({
        playerId: s.playerId,
        isCapped: false,
        retentionSlot: null,
        deductionLakhs: uncappedCost,
        salaryStatus: 'mega_uncapped_slab',
      });
    });
  }

  if (totalDeductionLakhs > profile.startingPurseLakhs) {
    return {
      ok: false,
      reason: `Retention deductions (${formatLakhs(totalDeductionLakhs)}) exceed the ${formatLakhs(profile.startingPurseLakhs)} starting purse.`,
    };
  }

  const rtmCardsTotal =
    profile.rtm.enabled && policy.maxTotalRetentionPlusRtm !== null && seasonYear > 2008
      ? Math.max(0, policy.maxTotalRetentionPlusRtm - selections.length)
      : 0;

  return {
    ok: true,
    items,
    totalDeductionLakhs,
    remainingPurseLakhs: profile.startingPurseLakhs - totalDeductionLakhs,
    rtmCardsTotal,
  };
}

export function checkRtmEligibilityForLot(params: {
  format: AuctionFormat;
  seasonYear: number;
  previousFranchiseId: string | null;
  winningTeamFranchiseId: string;
  eligibleTeam: {
    id: string;
    rtmCardsRemaining: number;
    remainingPurseLakhs: number;
    squadCount: number;
    overseasCount: number;
  } | null;
  playerIsCapped: boolean;
  playerIsOverseas: boolean;
  eligibleTeamCappedUsed: number;
  eligibleTeamUncappedUsed: number;
  currentBidLakhs: number;
}): { eligible: true } | { eligible: false; reason: string } {
  const profile = getRuleProfile(params.format);
  if (!profile.rtm.enabled) {
    return { eligible: false, reason: 'RTM is not available in Mini auctions.' };
  }
  if (params.seasonYear === 2008 || !params.previousFranchiseId) {
    return { eligible: false, reason: 'Player has no previous-season franchise.' };
  }
  if (!params.eligibleTeam) {
    return { eligible: false, reason: 'Previous franchise is not active in this season.' };
  }
  if (params.previousFranchiseId === params.winningTeamFranchiseId) {
    return { eligible: false, reason: 'Winning franchise already holds the highest bid.' };
  }
  if (params.eligibleTeam.rtmCardsRemaining <= 0) {
    return { eligible: false, reason: 'No RTM cards remaining.' };
  }
  if (
    params.playerIsCapped &&
    profile.retention.maxCapped !== null &&
    params.eligibleTeamCappedUsed >= profile.retention.maxCapped
  ) {
    return {
      eligible: false,
      reason: `Capped retention/RTM limit (${profile.retention.maxCapped}) already reached.`,
    };
  }
  if (
    !params.playerIsCapped &&
    profile.retention.maxUncapped !== null &&
    params.eligibleTeamUncappedUsed >= profile.retention.maxUncapped
  ) {
    return {
      eligible: false,
      reason: `Uncapped retention/RTM limit (${profile.retention.maxUncapped}) already reached.`,
    };
  }
  const constraint = validateTeamPurchaseEligibility(
    params.eligibleTeam,
    { isOverseas: params.playerIsOverseas },
    params.currentBidLakhs,
    params.format
  );
  if (!constraint.ok) {
    return { eligible: false, reason: constraint.reason };
  }
  return { eligible: true };
}

export interface OrderablePoolEntry {
  id: string;
  player_id: string;
  full_name: string;
  nationality: string;
  is_overseas: boolean;
  primary_role: 'Batter' | 'Bowler' | 'All-Rounder' | 'Wicketkeeper';
  base_price_lakhs: number;
  is_capped: boolean;
  is_marquee: boolean;
  auction_set: string | null;
  auction_order: number;
  previous_franchise_id: string | null;
}

const SPECIALTY_ORDER: Record<string, number> = {
  BA: 1,
  AL: 2,
  WK: 3,
  FA: 4,
  SP: 5,
};

function inferSpecialtyCode(entry: OrderablePoolEntry): 'BA' | 'AL' | 'WK' | 'FA' | 'SP' {
  const s = (entry.auction_set ?? '').toLowerCase();
  if (/\b(?:u?ba\d*)\b/.test(s) || s.includes('batter')) return 'BA';
  if (/\b(?:u?al\d*)\b/.test(s) || s.includes('all-rounder')) return 'AL';
  if (/\b(?:u?wk\d*)\b/.test(s) || s.includes('wicketkeeper')) return 'WK';
  if (/\b(?:u?sp\d*)\b/.test(s) || s.includes('spin')) return 'SP';
  if (/\b(?:u?fa\d*)\b/.test(s) || s.includes('fast')) return 'FA';

  switch (entry.primary_role) {
    case 'Batter':
      return 'BA';
    case 'All-Rounder':
      return 'AL';
    case 'Wicketkeeper':
      return 'WK';
    case 'Bowler':
    default:
      return 'FA';
  }
}

function buildCanonicalSetLabel(
  isCapped: boolean,
  spec: 'BA' | 'AL' | 'WK' | 'FA' | 'SP',
  roundNum: number,
  isAccelerated: boolean
): string {
  const capLabel = isCapped ? 'Capped' : 'Uncapped';
  const specNames: Record<'BA' | 'AL' | 'WK' | 'FA' | 'SP', string> = {
    BA: 'Batters',
    AL: 'All-Rounders',
    WK: 'Wicketkeepers',
    FA: 'Fast Bowlers',
    SP: 'Spin Bowlers',
  };
  if (isAccelerated) {
    return `Accelerated — ${capLabel} ${specNames[spec]}`;
  }
  const prefix = isCapped ? '' : 'U';
  return `${capLabel} ${specNames[spec]} (${prefix}${spec}${roundNum})`;
}

/**
 * Sort any historical year's auction pool into the official IPL auction presentation sequence:
 * - Mega Auction: Marquee (M1/M2) -> Capped (BA -> AL -> WK -> FA -> SP) -> Uncapped (UBA -> UAL -> UWK -> UFA -> USP) -> Round 2+ -> Accelerated
 * - Mini Auction: Capped (BA -> AL -> WK -> FA -> SP) -> Uncapped (UBA -> UAL -> UWK -> UFA -> USP) -> Round 2+ -> Accelerated
 */
export function sortPoolByOfficialIplOrder<T extends OrderablePoolEntry>(
  entries: T[],
  format: AuctionFormat
): T[] {
  const profile = getRuleProfile(format);
  const items = entries.map((e) => ({ ...e }));

  // If Mega format is selected on a historical Mini year with no native marquee players,
  // promote up to 10 top capped marquee-tier players (highest base price >= ₹1.5 Cr) into Marquee (M1).
  if (profile.marqueeSetEnabled && !items.some((e) => e.is_marquee)) {
    const elite = [...items]
      .filter((e) => e.is_capped && e.base_price_lakhs >= 150)
      .sort((a, b) => b.base_price_lakhs - a.base_price_lakhs || a.auction_order - b.auction_order)
      .slice(0, 10);
    const eliteIds = new Set(elite.map((e) => e.id));
    for (const item of items) {
      if (eliteIds.has(item.id)) {
        item.is_marquee = true;
        item.auction_set = 'Marquee (M1)';
      }
    }
  }

  const computeSortTuple = (entry: T): [number, number, number, number, number, number] => {
    const setStr = (entry.auction_set ?? '').toLowerCase();
    const spec = inferSpecialtyCode(entry);
    const specRank = SPECIALTY_ORDER[spec] ?? 9;
    const cappedRank = entry.is_capped ? 0 : 1;

    if (profile.marqueeSetEnabled && entry.is_marquee) {
      const mRound = setStr.includes('m2') ? 2 : 1;
      return [0, mRound, 0, 0, -entry.base_price_lakhs, entry.auction_order];
    }

    const isAccelerated = setStr.includes('accelerated');
    if (isAccelerated) {
      return [3, 99, cappedRank, specRank, -entry.base_price_lakhs, entry.auction_order];
    }

    // Standard set round (Round 1 = BA1..USP1, Round 2 = BA2..USP2, etc.)
    const mRnd = setStr.match(/\b(?:u?(?:ba|al|wk|fa|sp))(\d+)\b/);
    const roundNum = mRnd ? Number(mRnd[1]) : 1;

    return [1, roundNum, cappedRank, specRank, -entry.base_price_lakhs, entry.auction_order];
  };

  // In Mini auctions, relabel Marquee players into their Round 1 specialty set
  if (!profile.marqueeSetEnabled) {
    for (const item of items) {
      if (item.is_marquee || (item.auction_set ?? '').toLowerCase().includes('marquee')) {
        item.is_marquee = false;
        item.auction_set = buildCanonicalSetLabel(
          item.is_capped,
          inferSpecialtyCode(item),
          1,
          false
        );
      }
    }
  }

  return items.sort((a, b) => {
    const ka = computeSortTuple(a);
    const kb = computeSortTuple(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return ka[i] - kb[i];
    }
    return 0;
  });
}
