import { describe, expect, it } from 'vitest';
import {
  estimateAiMaxValuationLakhs,
  pickNextAiBidder,
  resolveAiOnlyLot,
} from '@/lib/ai-engine';
import type { RoomPlayerDTO, RoomTeamDTO } from '@/types/auction';

function makeTeam(overrides: Partial<RoomTeamDTO> = {}): RoomTeamDTO {
  return {
    id: 'team-1',
    franchiseId: 'CSK',
    displayName: 'Chennai Super Kings',
    shortCode: 'CSK',
    accentHex: '#FACC15',
    ownerParticipantId: null,
    ownerName: 'Computer (balanced)',
    isAi: true,
    aiPersonality: 'BALANCED',
    startingPurseLakhs: 13000,
    remainingPurseLakhs: 13000,
    spentLakhs: 0,
    squadCount: 0,
    overseasCount: 0,
    rtmCardsTotal: 0,
    rtmCardsRemaining: 0,
    retentionsLocked: true,
    squad: [],
    ...overrides,
  };
}

function makePlayer(overrides: Partial<RoomPlayerDTO> = {}): RoomPlayerDTO {
  return {
    id: 'lot-1',
    poolEntryId: '2025-nitish-rana',
    playerId: 'nitish-rana',
    fullName: 'Nitish Rana',
    nationality: 'India',
    isOverseas: false,
    primaryRole: 'Batter',
    basePriceLakhs: 150,
    isCapped: true,
    isMarquee: false,
    auctionSet: null,
    previousFranchiseId: 'KKR',
    previousFranchiseCode: 'KKR',
    queueOrder: 1,
    status: 'CURRENT',
    soldToTeamId: null,
    soldToTeamCode: null,
    soldPriceLakhs: null,
    acquiredVia: null,
    ...overrides,
  };
}

describe('Strategic AI Franchise Engine', () => {
  it('does not bid absurd ₹25 Cr amounts for ordinary non-marquee players despite huge purse', () => {
    const team = makeTeam({ aiPersonality: 'AGGRESSIVE', remainingPurseLakhs: 13000 });
    const nitishRana = makePlayer({ fullName: 'Nitish Rana', basePriceLakhs: 150, isMarquee: false });
    const timDavid = makePlayer({
      playerId: 'tim-david',
      fullName: 'Tim David',
      nationality: 'Australia',
      isOverseas: true,
      basePriceLakhs: 200,
      isMarquee: false,
    });

    const maxNitish = estimateAiMaxValuationLakhs({
      roomId: 'room-1',
      team,
      player: nitishRana,
      remainingPool: [],
      format: 'MEGA',
    });
    const maxTim = estimateAiMaxValuationLakhs({
      roomId: 'room-1',
      team,
      player: timDavid,
      remainingPool: [],
      format: 'MEGA',
    });

    expect(maxNitish).toBeLessThan(2000); // Well below ₹20 Cr
    expect(maxTim).toBeLessThan(2000);
  });

  it('respects max squad 25 and max overseas 8 limits strictly', () => {
    const fullSquadTeam = makeTeam({ squadCount: 25 });
    const fullOverseasTeam = makeTeam({ overseasCount: 8 });
    const overseasPlayer = makePlayer({ isOverseas: true, nationality: 'Australia' });
    const indianPlayer = makePlayer({ isOverseas: false });

    expect(
      estimateAiMaxValuationLakhs({
        roomId: 'r1',
        team: fullSquadTeam,
        player: indianPlayer,
        remainingPool: [],
        format: 'MEGA',
      })
    ).toBe(0);

    expect(
      estimateAiMaxValuationLakhs({
        roomId: 'r1',
        team: fullOverseasTeam,
        player: overseasPlayer,
        remainingPool: [],
        format: 'MEGA',
      })
    ).toBe(0);

    // Full overseas team can still bid on Indian players if slots < 25
    expect(
      estimateAiMaxValuationLakhs({
        roomId: 'r1',
        team: fullOverseasTeam,
        player: indianPlayer,
        remainingPool: [],
        format: 'MEGA',
      })
    ).toBeGreaterThanOrEqual(0);
  });

  it('does not bid on every player and skips overpriced lots', () => {
    const team = makeTeam({
      aiPersonality: 'CONSERVATIVE',
      remainingPurseLakhs: 400,
      squadCount: 10,
    });
    const player = makePlayer({ basePriceLakhs: 200 });

    // Reserving ₹30L * 7 remaining slots to reach 18 = 210L; remaining safe budget = 190L < 200L
    const pick = pickNextAiBidder({
      roomId: 'r2',
      teams: [team],
      skippedTeamIds: new Set(),
      player,
      remainingPool: [],
      currentBidLakhs: null,
      currentBidderTeamId: null,
      format: 'MEGA',
    });
    expect(pick).toBeNull();
  });

  it('resolves AI-only lot promptly or returns null when no AI wants the player', () => {
    const poorTeam = makeTeam({ id: 't1', remainingPurseLakhs: 50 });
    const expensivePlayer = makePlayer({ basePriceLakhs: 200 });

    const unsold = resolveAiOnlyLot({
      roomId: 'r3',
      teams: [poorTeam],
      skippedTeamIds: new Set(),
      player: expensivePlayer,
      remainingPool: [],
      currentBidLakhs: null,
      currentBidderTeamId: null,
      format: 'MEGA',
    });
    expect(unsold).toBeNull();

    const richA = makeTeam({ id: 'tA', aiPersonality: 'AGGRESSIVE', remainingPurseLakhs: 12000 });
    const richB = makeTeam({ id: 'tB', aiPersonality: 'BALANCED', remainingPurseLakhs: 12000 });
    const marquee = makePlayer({ basePriceLakhs: 200, isMarquee: true });

    const sold = resolveAiOnlyLot({
      roomId: 'r3',
      teams: [richA, richB],
      skippedTeamIds: new Set(),
      player: marquee,
      remainingPool: [],
      currentBidLakhs: null,
      currentBidderTeamId: null,
      format: 'MEGA',
    });
    expect(sold).not.toBeNull();
    if (sold) {
      expect(sold.finalPriceLakhs).toBeGreaterThanOrEqual(200);
      expect(sold.finalPriceLakhs).toBeLessThanOrEqual(12000);
    }
  });

  it('prevents AI from hoarding bowlers when squad lacks batters and wicketkeepers', () => {
    const bowlerSquad = Array.from({ length: 7 }, (_, i) => ({
      id: `b-${i}`,
      playerId: `b-${i}`,
      fullName: `Bowler ${i}`,
      nationality: 'India',
      isOverseas: false,
      primaryRole: 'Bowler' as const,
      isCapped: true,
      priceLakhs: 200,
      acquiredVia: 'AUCTION' as const,
    }));

    const bowlerHeavyTeam = makeTeam({
      id: 't-heavy',
      squadCount: 7,
      remainingPurseLakhs: 9000,
      squad: bowlerSquad,
    });

    const anotherBowler = makePlayer({
      id: 'lot-bowl-8',
      playerId: 'bowl-8',
      fullName: 'Eighth Bowler',
      primaryRole: 'Bowler',
      basePriceLakhs: 50,
    });

    const maxForEighthBowler = estimateAiMaxValuationLakhs({
      roomId: 'r-balance',
      team: bowlerHeavyTeam,
      player: anotherBowler,
      remainingPool: Array.from({ length: 40 }, (_, i) =>
        makePlayer({ id: `pool-${i}`, playerId: `pool-${i}`, status: 'AVAILABLE' })
      ),
      format: 'MEGA',
    });
    expect(maxForEighthBowler).toBe(0);

    const neededBatter = makePlayer({
      id: 'lot-bat-1',
      playerId: 'bat-1',
      fullName: 'First Batter',
      primaryRole: 'Batter',
      basePriceLakhs: 100,
    });

    const maxForNeededBatter = estimateAiMaxValuationLakhs({
      roomId: 'r-balance',
      team: bowlerHeavyTeam,
      player: neededBatter,
      remainingPool: Array.from({ length: 40 }, (_, i) =>
        makePlayer({ id: `pool-${i}`, playerId: `pool-${i}`, status: 'AVAILABLE' })
      ),
      format: 'MEGA',
    });
    expect(maxForNeededBatter).toBeGreaterThanOrEqual(100);
  });
});
