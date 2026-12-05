import { describe, expect, it } from 'vitest';
import { getRuleProfile, STANDARD_STARTING_PURSE_LAKHS } from '@/config/auction-rules';
import {
  checkRtmEligibilityForLot,
  getBidIncrementLakhs,
  getNextLegalBidLakhs,
  isValidManualCounterBid,
  type OrderablePoolEntry,
  sortPoolByOfficialIplOrder,
  validateAndComputeRetentions,
  validateTeamPurchaseEligibility,
} from '@/lib/rules-engine';

describe('IPL Auction Rules Engine', () => {
  it('enforces ₹130 Cr standard purse and 18–25 / max 8 overseas limits across formats', () => {
    expect(STANDARD_STARTING_PURSE_LAKHS).toBe(13000);
    for (const fmt of ['MINI', 'MEGA'] as const) {
      const profile = getRuleProfile(fmt);
      expect(profile.startingPurseLakhs).toBe(13000);
      expect(profile.squadLimits).toEqual({
        minPlayers: 18,
        maxPlayers: 25,
        maxOverseas: 8,
      });
    }
  });

  it('calculates real IPL bid increments across all price slabs', () => {
    expect(getNextLegalBidLakhs(null, 50, 'MEGA')).toBe(50);
    expect(getBidIncrementLakhs(50, 'MEGA')).toBe(5);
    expect(getNextLegalBidLakhs(95, 30, 'MEGA')).toBe(100);

    expect(getBidIncrementLakhs(100, 'MEGA')).toBe(10);
    expect(getNextLegalBidLakhs(190, 100, 'MINI')).toBe(200);

    expect(getBidIncrementLakhs(200, 'MEGA')).toBe(20);
    expect(getNextLegalBidLakhs(480, 200, 'MEGA')).toBe(500);

    expect(getBidIncrementLakhs(500, 'MEGA')).toBe(25);
    expect(getNextLegalBidLakhs(1200, 200, 'MINI')).toBe(1225);
  });

  it('enforces Mega retention limits (6 total, 5 capped, 2 uncapped) and exact deduction slabs', () => {
    const res = validateAndComputeRetentions(
      [
        { playerId: 'p1', isCapped: true, isOverseas: false, contractSalaryLakhs: 999, salaryStatus: 'verified' },
        { playerId: 'p2', isCapped: true, isOverseas: true, contractSalaryLakhs: 999, salaryStatus: 'verified' },
        { playerId: 'p3', isCapped: true, isOverseas: false, contractSalaryLakhs: 999, salaryStatus: 'verified' },
        { playerId: 'p4', isCapped: true, isOverseas: false, contractSalaryLakhs: 999, salaryStatus: 'verified' },
        { playerId: 'p5', isCapped: false, isOverseas: false, contractSalaryLakhs: 999, salaryStatus: 'verified' },
      ],
      'MEGA',
      2025
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      // 1800 + 1400 + 1100 + 1800 + 400 = 6500 Lakhs (₹65 Cr)
      expect(res.totalDeductionLakhs).toBe(6500);
      expect(res.remainingPurseLakhs).toBe(6500);
      expect(res.rtmCardsTotal).toBe(1);
    }

    // Reject 6 capped players (max 5 capped)
    const tooManyCapped = validateAndComputeRetentions(
      Array.from({ length: 6 }, (_, i) => ({
        playerId: `c${i}`,
        isCapped: true,
        isOverseas: false,
        contractSalaryLakhs: 500,
        salaryStatus: 'verified' as const,
      })),
      'MEGA',
      2025
    );
    expect(tooManyCapped.ok).toBe(false);

    // Reject 3 uncapped players (max 2 uncapped)
    const tooManyUncapped = validateAndComputeRetentions(
      Array.from({ length: 3 }, (_, i) => ({
        playerId: `u${i}`,
        isCapped: false,
        isOverseas: false,
        contractSalaryLakhs: 100,
        salaryStatus: 'verified' as const,
      })),
      'MEGA',
      2025
    );
    expect(tooManyUncapped.ok).toBe(false);
  });

  it('enforces Mini retention rules using existing contract salary with zero RTM cards', () => {
    const res = validateAndComputeRetentions(
      [
        { playerId: 'p1', isCapped: true, isOverseas: false, contractSalaryLakhs: 1600, salaryStatus: 'verified' },
        { playerId: 'p2', isCapped: false, isOverseas: false, contractSalaryLakhs: 30, salaryStatus: 'estimated' },
      ],
      'MINI',
      2025
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.totalDeductionLakhs).toBe(1630);
      expect(res.remainingPurseLakhs).toBe(13000 - 1630);
      expect(res.rtmCardsTotal).toBe(0);
    }
  });

  it('rejects retentions in 2008 because no 2007 IPL season exists', () => {
    const res = validateAndComputeRetentions(
      [{ playerId: 'p1', isCapped: true, isOverseas: false, contractSalaryLakhs: 400, salaryStatus: 'estimated' }],
      'MEGA',
      2008
    );
    expect(res.ok).toBe(false);
  });

  it('validates squad max 25, overseas max 8, purse limits, and RTM eligibility', () => {
    expect(
      validateTeamPurchaseEligibility(
        { remainingPurseLakhs: 500, squadCount: 25, overseasCount: 4 },
        { isOverseas: false },
        100,
        'MEGA'
      ).ok
    ).toBe(false);

    expect(
      validateTeamPurchaseEligibility(
        { remainingPurseLakhs: 500, squadCount: 20, overseasCount: 8 },
        { isOverseas: true },
        100,
        'MEGA'
      ).ok
    ).toBe(false);

    expect(
      validateTeamPurchaseEligibility(
        { remainingPurseLakhs: 150, squadCount: 15, overseasCount: 4 },
        { isOverseas: false },
        200,
        'MEGA'
      ).ok
    ).toBe(false);

    expect(
      checkRtmEligibilityForLot({
        format: 'MINI',
        seasonYear: 2025,
        previousFranchiseId: 'CSK',
        winningTeamFranchiseId: 'MI',
        eligibleTeam: { id: 't1', rtmCardsRemaining: 2, remainingPurseLakhs: 5000, squadCount: 10, overseasCount: 2 },
        playerIsCapped: true,
        playerIsOverseas: false,
        eligibleTeamCappedUsed: 1,
        eligibleTeamUncappedUsed: 0,
        currentBidLakhs: 600,
      }).eligible
    ).toBe(false);

    expect(
      isValidManualCounterBid(625, 600, 1000, 'MEGA').ok
    ).toBe(true);
    expect(
      isValidManualCounterBid(600, 600, 1000, 'MEGA').ok
    ).toBe(false);
  });

  it('orders MEGA auction lots by Marquee then Round 1 Capped & Uncapped specialties then Accelerated', () => {
    const mk = (
      id: string,
      role: OrderablePoolEntry['primary_role'],
      is_capped: boolean,
      is_marquee: boolean,
      auction_set: string | null,
      auction_order: number,
      base_price_lakhs = 100
    ): OrderablePoolEntry => ({
      id,
      player_id: id,
      full_name: id,
      nationality: 'India',
      is_overseas: false,
      primary_role: role,
      base_price_lakhs,
      is_capped,
      is_marquee,
      auction_set,
      auction_order,
      previous_franchise_id: null,
    });

    const input: OrderablePoolEntry[] = [
      mk('acc-bat', 'Batter', true, false, 'Accelerated — Batters', 1, 50),
      mk('usp1', 'Bowler', false, false, 'Uncapped Spin Bowlers (USP1)', 2, 30),
      mk('ufa1', 'Bowler', false, false, 'Uncapped Fast Bowlers (UFA1)', 3, 30),
      mk('uwk1', 'Wicketkeeper', false, false, 'Uncapped Wicketkeepers (UWK1)', 4, 30),
      mk('ual1', 'All-Rounder', false, false, 'Uncapped All-Rounders (UAL1)', 5, 30),
      mk('uba1', 'Batter', false, false, 'Uncapped Batters (UBA1)', 6, 30),
      mk('sp1', 'Bowler', true, false, 'Capped Spin Bowlers (SP1)', 7, 150),
      mk('fa1', 'Bowler', true, false, 'Capped Fast Bowlers (FA1)', 8, 150),
      mk('wk1', 'Wicketkeeper', true, false, 'Capped Wicketkeepers (WK1)', 9, 150),
      mk('al1', 'All-Rounder', true, false, 'Capped All-Rounders (AL1)', 10, 150),
      mk('ba1', 'Batter', true, false, 'Capped Batters (BA1)', 11, 150),
      mk('m1', 'All-Rounder', true, true, 'Marquee (M1)', 12, 200),
    ];

    const sorted = sortPoolByOfficialIplOrder(input, 'MEGA');
    expect(sorted.map((p) => p.id)).toEqual([
      'm1',
      'ba1',
      'al1',
      'wk1',
      'fa1',
      'sp1',
      'uba1',
      'ual1',
      'uwk1',
      'ufa1',
      'usp1',
      'acc-bat',
    ]);
  });

  it('orders MINI auction lots without a Mega Marquee set, starting with Capped Specialties', () => {
    const mk = (
      id: string,
      role: OrderablePoolEntry['primary_role'],
      is_capped: boolean,
      is_marquee: boolean,
      auction_set: string | null,
      auction_order: number,
      base_price_lakhs = 100
    ): OrderablePoolEntry => ({
      id,
      player_id: id,
      full_name: id,
      nationality: 'India',
      is_overseas: false,
      primary_role: role,
      base_price_lakhs,
      is_capped,
      is_marquee,
      auction_set,
      auction_order,
      previous_franchise_id: null,
    });

    const input: OrderablePoolEntry[] = [
      mk('acc', 'Batter', true, false, 'Accelerated — Batters', 1, 50),
      mk('usp1', 'Bowler', false, false, 'Uncapped Spin Bowlers (USP1)', 2, 30),
      mk('uba1', 'Batter', false, false, 'Uncapped Batters (UBA1)', 3, 30),
      mk('sp1', 'Bowler', true, false, 'Capped Spin Bowlers (SP1)', 4, 150),
      mk('fa1', 'Bowler', true, false, 'Capped Fast Bowlers (FA1)', 5, 150),
      mk('wk1', 'Wicketkeeper', true, false, 'Capped Wicketkeepers (WK1)', 6, 150),
      mk('al1', 'All-Rounder', true, false, 'Capped All-Rounders (AL1)', 7, 150),
      mk('m-bat', 'Batter', true, true, 'Marquee (M1)', 8, 200),
      mk('ba1', 'Batter', true, false, 'Capped Batters (BA1)', 9, 150),
    ];

    const sorted = sortPoolByOfficialIplOrder(input, 'MINI');
    // m-bat was flagged Marquee (M1), so in MINI it goes into Capped Batters (BA1) ahead of ba1 by auction_order/base_price
    expect(sorted.map((p) => p.id)).toEqual([
      'm-bat',
      'ba1',
      'al1',
      'wk1',
      'fa1',
      'sp1',
      'uba1',
      'usp1',
      'acc',
    ]);
  });

  it('promotes elite capped (>= 150L) players to Marquee (M1) in MEGA mode when no native marquee players exist', () => {
    const mk = (
      id: string,
      role: OrderablePoolEntry['primary_role'],
      is_capped: boolean,
      auction_set: string | null,
      auction_order: number,
      base_price_lakhs: number
    ): OrderablePoolEntry => ({
      id,
      player_id: id,
      full_name: id,
      nationality: 'India',
      is_overseas: false,
      primary_role: role,
      base_price_lakhs,
      is_capped,
      is_marquee: false,
      auction_set,
      auction_order,
      previous_franchise_id: null,
    });

    const input: OrderablePoolEntry[] = [
      mk('regular-bat', 'Batter', true, 'Capped Batters (BA1)', 1, 100),
      mk('elite-bowl', 'Bowler', true, 'Capped Fast Bowlers (FA1)', 2, 200),
      mk('uncapped-bat', 'Batter', false, 'Uncapped Batters (UBA1)', 3, 20),
    ];

    const sorted = sortPoolByOfficialIplOrder(input, 'MEGA');
    expect(sorted.map((p) => p.id)).toEqual([
      'elite-bowl',
      'regular-bat',
      'uncapped-bat',
    ]);
    expect(sorted[0].is_marquee).toBe(true);
    expect(sorted[0].auction_set).toBe('Marquee (M1)');
  });
});
