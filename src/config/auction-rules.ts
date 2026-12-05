/**
 * Configurable IPL Auction Rules Engine Configuration
 *
 * Rules are stored as structured configuration with explicit source references
 * and effective dates so official rule updates can be applied in one place
 * without rewriting application logic.
 *
 * Note: All monetary values are integer INR Lakhs (1 Crore = 100 Lakhs).
 */

export type AuctionFormat = 'MINI' | 'MEGA';

export interface BidIncrementTier {
  /** Inclusive lower bound in INR Lakhs */
  minLakhs: number;
  /** Exclusive upper bound in INR Lakhs (null = unbounded) */
  maxLakhsExclusive: number | null;
  /** Step size in INR Lakhs */
  incrementLakhs: number;
}

export interface RetentionPolicyConfig {
  enabled: boolean;
  /** Combined maximum of pre-auction retentions + RTM cards */
  maxTotalRetentionPlusRtm: number | null;
  /** Maximum capped players via retention + RTM */
  maxCapped: number | null;
  /** Maximum uncapped Indian players via retention + RTM */
  maxUncapped: number | null;
  /** Ordered Mega-style deduction slabs in INR Lakhs (index 0 = Slot 1) */
  cappedDeductionSlabsLakhs: number[] | null;
  /** Fixed Mega-style uncapped deduction in INR Lakhs */
  uncappedDeductionLakhs: number | null;
  /** If true, Mini-auction style: deduct existing contract value (or documented estimate) */
  usePreviousContractSalary: boolean;
}

export interface AuctionRuleProfile {
  format: AuctionFormat;
  displayName: string;
  effectiveDate: string;
  sourceReference: string;
  /** Custom simulator setting: fixed ₹130 Cr (13000 Lakhs) starting purse across all years & formats */
  startingPurseLakhs: number;
  squadLimits: {
    minPlayers: number;
    maxPlayers: number;
    maxOverseas: number;
  };
  bidIncrements: BidIncrementTier[];
  marqueeSetEnabled: boolean;
  rtm: {
    enabled: boolean;
    defaultDecisionTimerSeconds: number;
    allowSingleCounterBid: boolean;
  };
  retention: RetentionPolicyConfig;
}

export const STANDARD_STARTING_PURSE_LAKHS = 13000; // ₹130 Crore

export const STANDARD_SQUAD_LIMITS = {
  minPlayers: 18,
  maxPlayers: 25,
  maxOverseas: 8,
} as const;

/**
 * Verified IPL 2025-2027 bid increment slabs:
 * - Below ₹1 Cr (< 100L): +₹5 Lakh
 * - ₹1 Cr to < ₹2 Cr (100L - 199L): +₹10 Lakh
 * - ₹2 Cr to < ₹5 Cr (200L - 499L): +₹20 Lakh
 * - ₹5 Cr and above (>= 500L): +₹25 Lakh
 */
export const STANDARD_BID_INCREMENTS: BidIncrementTier[] = [
  { minLakhs: 0, maxLakhsExclusive: 100, incrementLakhs: 5 },
  { minLakhs: 100, maxLakhsExclusive: 200, incrementLakhs: 10 },
  { minLakhs: 200, maxLakhsExclusive: 500, incrementLakhs: 20 },
  { minLakhs: 500, maxLakhsExclusive: null, incrementLakhs: 25 },
];

export const AUCTION_RULE_PROFILES: Record<AuctionFormat, AuctionRuleProfile> = {
  MEGA: {
    format: 'MEGA',
    displayName: 'Mega Auction',
    effectiveDate: '2024-09-28 (IPL 2025-2027 Cycle)',
    sourceReference: 'BCCI / IPL Governing Council Player Regulations 2025-2027 (iplt20.com)',
    startingPurseLakhs: STANDARD_STARTING_PURSE_LAKHS,
    squadLimits: { ...STANDARD_SQUAD_LIMITS },
    bidIncrements: STANDARD_BID_INCREMENTS,
    marqueeSetEnabled: true,
    rtm: {
      enabled: true,
      defaultDecisionTimerSeconds: 18,
      allowSingleCounterBid: true,
    },
    retention: {
      enabled: true,
      maxTotalRetentionPlusRtm: 6,
      maxCapped: 5,
      maxUncapped: 2,
      cappedDeductionSlabsLakhs: [1800, 1400, 1100, 1800, 1400],
      uncappedDeductionLakhs: 400,
      usePreviousContractSalary: false,
    },
  },
  MINI: {
    format: 'MINI',
    displayName: 'Mini Auction',
    effectiveDate: '2025-11-15 (IPL 2025-2027 Cycle Mini Auction Rules)',
    sourceReference: 'BCCI / IPL Governing Council Retention & Mini Auction Framework (iplt20.com)',
    startingPurseLakhs: STANDARD_STARTING_PURSE_LAKHS,
    squadLimits: { ...STANDARD_SQUAD_LIMITS },
    bidIncrements: STANDARD_BID_INCREMENTS,
    marqueeSetEnabled: false,
    rtm: {
      enabled: false,
      defaultDecisionTimerSeconds: 18,
      allowSingleCounterBid: false,
    },
    retention: {
      enabled: true,
      maxTotalRetentionPlusRtm: null, // Limited by squad max (25), overseas max (8), and purse (₹130 Cr)
      maxCapped: null,
      maxUncapped: null,
      cappedDeductionSlabsLakhs: null,
      uncappedDeductionLakhs: null,
      usePreviousContractSalary: true,
    },
  },
};

export function getRuleProfile(format: AuctionFormat): AuctionRuleProfile {
  return AUCTION_RULE_PROFILES[format];
}
