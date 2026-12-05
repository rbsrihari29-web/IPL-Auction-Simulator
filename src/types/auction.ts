import type { AuctionFormat } from '@/config/auction-rules';

export type RoomStatus = 'LOBBY' | 'RETENTION' | 'ACTIVE' | 'COMPLETED';
export type AuctionPhase =
  | 'NONE'
  | 'BIDDING'
  | 'RTM_ASK_ORIGINAL'
  | 'RTM_COUNTER_BID'
  | 'RTM_FINAL_MATCH';

export type PlayerRole = 'Batter' | 'Bowler' | 'All-Rounder' | 'Wicketkeeper';
export type RoomPlayerStatus = 'AVAILABLE' | 'CURRENT' | 'SOLD' | 'UNSOLD' | 'RETAINED';
export type AiPersonality =
  | 'CONSERVATIVE'
  | 'AGGRESSIVE'
  | 'BALANCED'
  | 'SPECIALIST'
  | 'OPPORTUNISTIC';

export interface ParticipantDTO {
  id: string;
  displayName: string;
  isAdmin: boolean;
  isReady: boolean;
  isConnected: boolean;
  claimedTeamId: string | null;
}

export interface SquadPlayerDTO {
  id: string;
  playerId: string;
  fullName: string;
  nationality: string;
  isOverseas: boolean;
  primaryRole: PlayerRole;
  isCapped: boolean;
  priceLakhs: number;
  acquiredVia: 'RETENTION' | 'AUCTION' | 'RTM' | 'AI_FILL';
}

export interface RoomTeamDTO {
  id: string;
  franchiseId: string;
  displayName: string;
  shortCode: string;
  accentHex: string;
  ownerParticipantId: string | null;
  ownerName: string;
  isAi: boolean;
  aiPersonality: AiPersonality | null;
  startingPurseLakhs: number;
  remainingPurseLakhs: number;
  spentLakhs: number;
  squadCount: number;
  overseasCount: number;
  rtmCardsTotal: number;
  rtmCardsRemaining: number;
  retentionsLocked: boolean;
  squad: SquadPlayerDTO[];
}

export interface RoomPlayerDTO {
  id: string;
  poolEntryId: string;
  playerId: string;
  fullName: string;
  nationality: string;
  isOverseas: boolean;
  primaryRole: PlayerRole;
  basePriceLakhs: number;
  isCapped: boolean;
  isMarquee: boolean;
  auctionSet: string | null;
  previousFranchiseId: string | null;
  previousFranchiseCode: string | null;
  queueOrder: number;
  status: RoomPlayerStatus;
  soldToTeamId: string | null;
  soldToTeamCode: string | null;
  soldPriceLakhs: number | null;
  acquiredVia: string | null;
}

export interface PreviousSquadEligiblePlayerDTO {
  playerId: string;
  fullName: string;
  nationality: string;
  isOverseas: boolean;
  primaryRole: PlayerRole;
  isCapped: boolean;
  contractSalaryLakhs: number;
  salaryStatus: 'verified' | 'reported' | 'estimated';
}

export interface RoomSnapshot {
  serverNowMs: number;
  room: {
    id: string;
    roomCode: string;
    seasonYear: number;
    format: AuctionFormat;
    bidTimerSeconds: 5 | 10 | 15;
    rtmTimerSeconds: number;
    status: RoomStatus;
    auctionPhase: AuctionPhase;
    isPaused: boolean;
    isSaved: boolean;
    lotVersion: number;
    currentLotIndex: number;
    currentBidLakhs: number | null;
    nextLegalBidLakhs: number | null;
    currentBidderTeamId: string | null;
    rtmEligibleTeamId: string | null;
    rtmCounterBidLakhs: number | null;
    phaseStartedAtMs: number | null;
    phaseExpiresAtMs: number | null;
    remainingMsOnPause: number | null;
    poolCoverageNote: string | null;
  };
  me: {
    participantId: string;
    displayName: string;
    isAdmin: boolean;
    claimedTeamId: string | null;
  };
  participants: ParticipantDTO[];
  teams: RoomTeamDTO[];
  currentPlayer: RoomPlayerDTO | null;
  queue: RoomPlayerDTO[];
  skippedTeamIds: string[];
  myEligibleRetentions: PreviousSquadEligiblePlayerDTO[];
  mySelectedRetentionIds: string[];
}

export interface SavedHistoryRecord {
  id: string;
  roomCode: string;
  seasonYear: number;
  format: AuctionFormat;
  savedAt: string;
  savedByName: string;
  summary: {
    totalPlayersSold: number;
    totalPlayersUnsold: number;
    totalPurchases: number;
    totalSpentLakhs: number;
    humanParticipantsCount: number;
    aiFranchisesCount: number;
    participants: Array<{
      displayName: string;
      franchiseName: string;
      shortCode: string;
      isAdmin: boolean;
    }>;
    franchises: Array<{
      franchiseId: string;
      displayName: string;
      shortCode: string;
      ownerLabel: string;
      isAi: boolean;
      spentLakhs: number;
      remainingPurseLakhs: number;
      squadSize: number;
      overseasCount: number;
      meetsMinimumSquad: boolean;
      squad: Array<{
        playerId: string;
        fullName: string;
        primaryRole: PlayerRole;
        isOverseas: boolean;
        priceLakhs: number;
        acquiredVia: string;
      }>;
    }>;
  };
}
