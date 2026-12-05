import { beforeEach, describe, expect, it } from 'vitest';
import {
  adminControlAction,
  adminProceedToBidding,
  claimFranchise,
  closeUnsavedRoom,
  createRoom,
  getRoomSnapshot,
  joinRoom,
  listSavedAuctionHistory,
  placeBid,
  runAiStep,
  saveAuctionToHistory,
  skipLot,
  startAuction,
  submitRetentions,
  submitRtmAction,
  tickAuctionExpiry,
} from '@/lib/auction-service';
import { dbQuery, resetTestDatabase } from '@/lib/db';
import { resetSeedCache } from '@/lib/historical-seed';

describe('Multiplayer Auction Engine & Persistence (PostgreSQL Integration)', () => {
  beforeEach(async () => {
    process.env.PGLITE_MEMORY = '1';
    resetSeedCache();
    await resetTestDatabase();
  });

  it('supports room creation, joining, exclusive franchise claims, and blocks late joins', async () => {
    const created = await createRoom({
      displayName: 'Alice',
      seasonYear: 2014,
      format: 'MEGA', // Independent of 2014's historical format!
      bidTimerSeconds: 10,
    });

    expect(created.snapshot.teams).toHaveLength(8);
    expect(created.snapshot.teams.map((t) => t.displayName)).toContain('Delhi Daredevils');
    expect(created.snapshot.teams.map((t) => t.displayName)).not.toContain('Gujarat Titans');

    const joined = await joinRoom({
      roomCode: created.roomCode,
      displayName: 'Bob',
    });

    const team1 = created.snapshot.teams[0].id;
    const team2 = created.snapshot.teams[1].id;

    await claimFranchise({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      teamId: team1,
    });

    // Bob cannot claim Alice's franchise
    await expect(
      claimFranchise({
        roomCode: created.roomCode,
        participantId: joined.snapshot.me.participantId,
        teamId: team1,
      })
    ).rejects.toThrow(/already claimed/i);

    // Non-admin cannot start auction
    await claimFranchise({
      roomCode: created.roomCode,
      participantId: joined.snapshot.me.participantId,
      teamId: team2,
    });
    await expect(
      startAuction({
        roomCode: created.roomCode,
        participantId: joined.snapshot.me.participantId,
      })
    ).rejects.toThrow(/only the room admin/i);

    const started = await startAuction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
    });
    expect(started.room.status).toBe('RETENTION');

    // Late joining blocked once started
    await expect(
      joinRoom({ roomCode: created.roomCode, displayName: 'Charlie' })
    ).rejects.toThrow(/already started/i);
  });

  it('skips retention phase cleanly in 2008 and runs atomic bidding + pause/resume + early end + history', async () => {
    const created = await createRoom({
      displayName: 'Host',
      seasonYear: 2008,
      format: 'MINI',
      bidTimerSeconds: 10,
    });

    const myTeam = created.snapshot.teams.find((t) => t.shortCode === 'CSK')!;
    await claimFranchise({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      teamId: myTeam.id,
    });

    const started = await startAuction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
    });

    // 2008 has no 2007 squads -> skips RETENTION directly into ACTIVE / BIDDING
    expect(started.room.status).toBe('ACTIVE');
    expect(started.room.auctionPhase).toBe('BIDDING');
    expect(started.currentPlayer).not.toBeNull();
    expect(started.teams.every((t) => t.rtmCardsTotal === 0)).toBe(true);

    // Place valid bid with idempotency key; duplicate retry does not double-bid
    const idem = 'bid-key-1';
    const bid1 = await placeBid({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      idempotencyKey: idem,
      expectedLotVersion: started.room.lotVersion,
    });
    const firstBidAmount = bid1.snapshot.room.currentBidLakhs!;
    expect(firstBidAmount).toBe(started.currentPlayer!.basePriceLakhs);

    const dupRetry = await placeBid({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      idempotencyKey: idem,
    });
    expect(dupRetry.snapshot.room.currentBidLakhs).toBe(firstBidAmount);

    // Pause and resume preserve exact bid & player
    const paused = await adminControlAction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      action: 'PAUSE',
    });
    expect(paused.snapshot.room.isPaused).toBe(true);
    expect(paused.snapshot.room.remainingMsOnPause).toBeGreaterThan(0);

    // Bids rejected while paused
    await expect(
      placeBid({
        roomCode: created.roomCode,
        participantId: created.snapshot.me.participantId,
      })
    ).rejects.toThrow(/paused/i);

    const resumed = await adminControlAction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      action: 'RESUME',
    });
    expect(resumed.snapshot.room.isPaused).toBe(false);

    // Admin timer change updates duration without resetting current bid
    const timerChanged = await adminControlAction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      action: 'SET_TIMER',
      bidTimerSeconds: 5,
    });
    expect(timerChanged.snapshot.room.bidTimerSeconds).toBe(5);
    expect(timerChanged.snapshot.room.currentBidLakhs).toBe(firstBidAmount);

    // End Auction Early: finalizes current bid safely, fills AI squads, NEVER auto-fills human squad
    const ended = await adminControlAction({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
      action: 'END_EARLY',
    });
    expect(ended.snapshot.room.status).toBe('COMPLETED');

    const humanAfter = ended.snapshot.teams.find((t) => t.id === myTeam.id)!;
    expect(humanAfter.squadCount).toBe(1); // Only the 1 bid won, NOT auto-filled to 18!
    expect(humanAfter.remainingPurseLakhs).toBe(13000 - firstBidAmount);

    const aiTeams = ended.snapshot.teams.filter((t) => t.isAi);
    for (const ai of aiTeams) {
      expect(ai.squadCount).toBeGreaterThan(0);
      expect(ai.squadCount).toBeLessThanOrEqual(25);
      expect(ai.overseasCount).toBeLessThanOrEqual(8);
      expect(ai.remainingPurseLakhs).toBeGreaterThanOrEqual(0);
    }

    // Before saving, Auction History must be empty
    expect(await listSavedAuctionHistory()).toHaveLength(0);

    // Save to Auction History
    const saved = await saveAuctionToHistory({
      roomCode: created.roomCode,
      participantId: created.snapshot.me.participantId,
    });
    const history = await listSavedAuctionHistory();
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(saved.historyId);
    expect(history[0].seasonYear).toBe(2008);
    expect(history[0].format).toBe('MINI');
    expect(history[0].summary.franchises.find((f) => f.shortCode === 'CSK')?.meetsMinimumSquad).toBe(false);
  });

  it('executes the exact 3-step Mega RTM counter-bid flow and deducts purse/RTM card only from winner', async () => {
    const alice = await createRoom({
      displayName: 'Alice',
      seasonYear: 2025,
      format: 'MEGA',
      bidTimerSeconds: 10,
    });
    const bob = await joinRoom({ roomCode: alice.roomCode, displayName: 'Bob' });

    // Alice claims DC (Rishabh Pant's 2024 franchise), Bob claims LSG
    const dcTeam = alice.snapshot.teams.find((t) => t.franchiseId === 'DC_DEL')!;
    const lsgTeam = alice.snapshot.teams.find((t) => t.franchiseId === 'LSG')!;

    await claimFranchise({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
      teamId: dcTeam.id,
    });
    await claimFranchise({
      roomCode: alice.roomCode,
      participantId: bob.snapshot.me.participantId,
      teamId: lsgTeam.id,
    });

    await startAuction({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
    });

    // Both teams confirm 0 retentions so DC keeps 6 RTM cards & Pant stays in auction pool
    await submitRetentions({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
      playerIds: [],
    });
    const live = await submitRetentions({
      roomCode: alice.roomCode,
      participantId: bob.snapshot.me.participantId,
      playerIds: [],
    });
    expect(live.room.status).toBe('ACTIVE');

    // Move queue directly to a DC_DEL previous player (e.g. Rishabh Pant) for deterministic RTM test
    const pantLot = live.queue.find((q) => q.playerId === 'rishabh-pant')!;
    expect(pantLot).toBeDefined();

    // Set Rishabh Pant as CURRENT lot cleanly in DB
    await dbQuery("UPDATE room_players SET status = 'AVAILABLE' WHERE room_id = $1 AND status = 'CURRENT'", [
      live.room.id,
    ]);
    await dbQuery("UPDATE room_players SET status = 'CURRENT' WHERE id = $1", [pantLot.id]);
    await dbQuery(
      `UPDATE rooms
       SET current_pool_entry_id = $1, current_bid_lakhs = NULL, current_bidder_team_id = NULL,
           phase_expires_at = NOW() + INTERVAL '10 seconds', lot_version = lot_version + 1
       WHERE id = $2`,
      [pantLot.poolEntryId, live.room.id]
    );

    // Bob (LSG) bids ₹2 Cr (200L)
    await placeBid({
      roomCode: alice.roomCode,
      participantId: bob.snapshot.me.participantId,
    });

    // Force timer expiry -> triggers RTM_ASK_ORIGINAL for Alice (DC)
    await dbQuery("UPDATE rooms SET phase_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [
      live.room.id,
    ]);
    const rtmAsk = await tickAuctionExpiry({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
    });
    expect(rtmAsk.snapshot.room.auctionPhase).toBe('RTM_ASK_ORIGINAL');
    expect(rtmAsk.snapshot.room.rtmEligibleTeamId).toBe(dcTeam.id);

    // Non-eligible Bob cannot answer Step 1
    await expect(
      submitRtmAction({
        roomCode: alice.roomCode,
        participantId: bob.snapshot.me.participantId,
        decision: 'YES',
      })
    ).rejects.toThrow(/only the rtm-eligible/i);

    // Step 1: Alice (DC) selects YES
    const step2 = await submitRtmAction({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
      decision: 'YES',
    });
    expect(step2.snapshot.room.auctionPhase).toBe('RTM_COUNTER_BID');

    // Step 2: Bob (LSG) enters manual counter-bid of ₹6 Cr (600L)
    const step3 = await submitRtmAction({
      roomCode: alice.roomCode,
      participantId: bob.snapshot.me.participantId,
      counterBidLakhs: 600,
    });
    expect(step3.snapshot.room.auctionPhase).toBe('RTM_FINAL_MATCH');
    expect(step3.snapshot.room.rtmCounterBidLakhs).toBe(600);

    // Step 3: Alice (DC) clicks Yes, match!
    const matched = await submitRtmAction({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
      decision: 'YES',
    });

    const dcAfter = matched.snapshot.teams.find((t) => t.id === dcTeam.id)!;
    const lsgAfter = matched.snapshot.teams.find((t) => t.id === lsgTeam.id)!;

    // Only DC pays ₹6 Cr and loses 1 RTM card; LSG pays nothing
    expect(dcAfter.spentLakhs).toBe(600);
    expect(dcAfter.remainingPurseLakhs).toBe(13000 - 600);
    expect(dcAfter.rtmCardsRemaining).toBe(5);
    expect(dcAfter.squad.some((p) => p.playerId === 'rishabh-pant')).toBe(true);

    expect(lsgAfter.spentLakhs).toBe(0);
    expect(lsgAfter.remainingPurseLakhs).toBe(13000);
    expect(lsgAfter.squad).toHaveLength(0);
  });

  it('prevents concurrent simultaneous bids from corrupting state and deletes unsaved closed rooms', async () => {
    const alice = await createRoom({
      displayName: 'Alice',
      seasonYear: 2025,
      format: 'MINI',
      bidTimerSeconds: 10,
    });
    const bob = await joinRoom({ roomCode: alice.roomCode, displayName: 'Bob' });

    await claimFranchise({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
      teamId: alice.snapshot.teams[0].id,
    });
    await claimFranchise({
      roomCode: alice.roomCode,
      participantId: bob.snapshot.me.participantId,
      teamId: bob.snapshot.teams[1].id,
    });

    await startAuction({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
    });
    const active = await adminProceedToBidding({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
    });

    // Simultaneous bids claiming same expectedLotVersion: one succeeds, one rejects safely!
    const results = await Promise.allSettled([
      placeBid({
        roomCode: alice.roomCode,
        participantId: alice.snapshot.me.participantId,
        expectedLotVersion: active.room.lotVersion,
      }),
      placeBid({
        roomCode: alice.roomCode,
        participantId: bob.snapshot.me.participantId,
        expectedLotVersion: active.room.lotVersion,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // If all humans skip, AI resolves promptly
    const afterSkip1 = await skipLot({
      roomCode: alice.roomCode,
      participantId:
        fulfilled[0].value.snapshot.room.currentBidderTeamId === alice.snapshot.teams[0].id
          ? bob.snapshot.me.participantId
          : alice.snapshot.me.participantId,
    });
    expect(afterSkip1.snapshot.room.status).toBe('ACTIVE');

    // Closing unsaved room deletes it completely and does not add to Auction History
    await closeUnsavedRoom({
      roomCode: alice.roomCode,
      participantId: alice.snapshot.me.participantId,
    });
    await expect(
      getRoomSnapshot(alice.roomCode, alice.snapshot.me.participantId)
    ).rejects.toThrow(/not found/i);
    expect(await listSavedAuctionHistory()).toHaveLength(0);
  });

  it('triggers AI bids via runAiStep when a lot opens in 2025 Mega Auction', async () => {
    const host = await createRoom({
      displayName: 'Host',
      seasonYear: 2025,
      format: 'MEGA',
      bidTimerSeconds: 10,
    });
    await claimFranchise({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
      teamId: host.snapshot.teams[0].id,
    });
    await startAuction({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
    });
    const live = await adminProceedToBidding({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
    });

    expect(live.room.status).toBe('ACTIVE');
    expect(live.room.currentBidLakhs).toBeNull();

    const step1 = await runAiStep({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
      expectedLotVersion: live.room.lotVersion,
    });
    expect(step1.acted).toBe(true);
    expect(step1.snapshot.room.currentBidLakhs).toBe(live.currentPlayer!.basePriceLakhs);
    expect(step1.snapshot.room.currentBidderTeamId).not.toBeNull();

    // Second AI step escalates the bid further
    const step2 = await runAiStep({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
      expectedLotVersion: step1.snapshot.room.lotVersion,
    });
    expect(step2.acted).toBe(true);
    expect(step2.snapshot.room.currentBidLakhs!).toBeGreaterThan(
      step1.snapshot.room.currentBidLakhs!
    );
  });

  it('fills ALL 9 AI squads to >= 18 players on End Auction Early in both 2025 Mega and 2026 Mini while leaving human team untouched', async () => {
    for (const scenario of [
      { year: 2025, format: 'MEGA' as const },
      { year: 2026, format: 'MINI' as const },
    ]) {
      const host = await createRoom({
        displayName: 'SoloHuman',
        seasonYear: scenario.year,
        format: scenario.format,
        bidTimerSeconds: 10,
      });
      const myTeam = host.snapshot.teams[0];
      await claimFranchise({
        roomCode: host.roomCode,
        participantId: host.snapshot.me.participantId,
        teamId: myTeam.id,
      });
      await startAuction({
        roomCode: host.roomCode,
        participantId: host.snapshot.me.participantId,
      });
      await adminProceedToBidding({
        roomCode: host.roomCode,
        participantId: host.snapshot.me.participantId,
      });

      const ended = await adminControlAction({
        roomCode: host.roomCode,
        participantId: host.snapshot.me.participantId,
        action: 'END_EARLY',
      });

      const human = ended.snapshot.teams.find((t) => t.id === myTeam.id)!;
      expect(human.squadCount).toBe(0); // Never auto-filled

      const aiTeams = ended.snapshot.teams.filter((t) => t.isAi);
      expect(aiTeams).toHaveLength(9);
      for (const ai of aiTeams) {
        expect(ai.squadCount).toBeGreaterThanOrEqual(18);
        expect(ai.squadCount).toBeLessThanOrEqual(25);
        expect(ai.overseasCount).toBeLessThanOrEqual(8);
        expect(ai.remainingPurseLakhs).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('ignores stale skip requests with old expectedLotIndex so subsequent lots are never skipped accidentally', async () => {
    const host = await createRoom({
      displayName: 'Host',
      seasonYear: 2025,
      format: 'MEGA',
      bidTimerSeconds: 5,
    });
    const myTeam = host.snapshot.teams[0];
    await claimFranchise({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
      teamId: myTeam.id,
    });
    await startAuction({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
    });
    const active = await adminProceedToBidding({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
    });

    const firstLotIdx = active.room.currentLotIndex;
    expect(firstLotIdx).toBe(1);

    // Skip Lot #1 cleanly
    const afterFirstSkip = await skipLot({
      roomCode: host.roomCode,
      participantId: host.snapshot.me.participantId,
      expectedLotIndex: firstLotIdx,
    });
    const nextIdx = afterFirstSkip.snapshot.room.currentLotIndex;
    expect(nextIdx).toBeGreaterThanOrEqual(1);

    // Even if in RTM or already on Lot #2, sending expectedLotIndex = 1 again must NEVER skip Lot #2!
    if (afterFirstSkip.snapshot.room.auctionPhase === 'BIDDING' && nextIdx > firstLotIdx) {
      const stale = await skipLot({
        roomCode: host.roomCode,
        participantId: host.snapshot.me.participantId,
        expectedLotIndex: firstLotIdx,
      });
      expect(stale.snapshot.room.currentLotIndex).toBe(nextIdx);
      expect(stale.message).toMatch(/already advanced/i);
    }
  });
});
