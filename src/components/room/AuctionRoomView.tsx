'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Gavel,
  Pause,
  Play,
  ShieldCheck,
  SkipForward,
  Square,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { getRuleProfile } from '@/config/auction-rules';
import {
  getFranchiseTheme,
  playFranchiseTheme,
  unlockAudioContext,
} from '@/lib/franchise-themes';
import { formatLakhs, parseCroresToLakhs } from '@/lib/money';
import {
  getNextLegalBidLakhs,
  validateTeamPurchaseEligibility,
} from '@/lib/rules-engine';
import type { RoomSnapshot } from '@/types/auction';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

function computeCountdownSec(
  isPaused: boolean,
  phaseExpiresAtMs: number | null,
  remainingMsOnPause: number | null,
  clockOffsetMs: number
): number {
  if (isPaused) {
    return Math.max(0, Math.ceil((remainingMsOnPause ?? 0) / 1000));
  }
  if (!phaseExpiresAtMs) return 0;
  const diff = Math.max(0, phaseExpiresAtMs - (Date.now() + clockOffsetMs));
  return Math.max(0, Math.ceil(diff / 1000));
}

function useCountdownSeconds(
  isPaused: boolean,
  phaseExpiresAtMs: number | null,
  remainingMsOnPause: number | null,
  clockOffsetMs: number
): number {
  const [sec, setSec] = useState<number>(() =>
    computeCountdownSec(isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs)
  );

  useEffect(() => {
    setSec(computeCountdownSec(isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs));
    if (isPaused || !phaseExpiresAtMs) return;

    const id = setInterval(() => {
      const next = computeCountdownSec(isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs);
      setSec((prev) => (prev === next ? prev : next));
    }, 100);
    return () => clearInterval(id);
  }, [isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs]);

  return sec;
}

function AuctionCountdownBadge({
  isPaused,
  phaseExpiresAtMs,
  remainingMsOnPause,
  clockOffsetMs,
}: {
  isPaused: boolean;
  phaseExpiresAtMs: number | null;
  remainingMsOnPause: number | null;
  clockOffsetMs: number;
}) {
  const sec = useCountdownSeconds(isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs);
  return (
    <div
      className={`flex items-center gap-2 rounded-xl border px-3.5 py-1.5 font-mono text-2xl font-bold tabular-nums ${
        isPaused
          ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
          : sec <= 3
            ? 'border-red-500/50 bg-red-500/15 text-red-400'
            : 'border-slate-700 bg-slate-900 text-white'
      }`}
    >
      <Clock className="h-5 w-5" />
      {isPaused ? 'PAUSED' : `${sec}s`}
    </div>
  );
}

function AuctionCountdownInline({
  isPaused,
  phaseExpiresAtMs,
  remainingMsOnPause,
  clockOffsetMs,
}: {
  isPaused: boolean;
  phaseExpiresAtMs: number | null;
  remainingMsOnPause: number | null;
  clockOffsetMs: number;
}) {
  const sec = useCountdownSeconds(isPaused, phaseExpiresAtMs, remainingMsOnPause, clockOffsetMs);
  return <>{sec}s to decide</>;
}

export function AuctionRoomView({
  snapshot,
  clockOffsetMs,
  statusBanner,
  connectionState,
  onSnapshot,
  onBanner,
  onMutationStart,
  onMutationEnd,
}: {
  snapshot: RoomSnapshot;
  clockOffsetMs: number;
  statusBanner: string | null;
  connectionState: 'connected' | 'reconnecting';
  onSnapshot: (s: RoomSnapshot, timing?: { reqStartMs: number; reqEndMs: number }) => void;
  onBanner: (msg: string) => void;
  onMutationStart?: () => void;
  onMutationEnd?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [poolFilter, setPoolFilter] = useState<'ALL' | 'UPCOMING' | 'SOLD' | 'UNSOLD'>('ALL');
  const [showAllPool, setShowAllPool] = useState(false);
  const [showTeamsModal, setShowTeamsModal] = useState(false);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [counterInputCr, setCounterInputCr] = useState('');
  const [isMuted, setIsMuted] = useState(false);
  const [soldCelebration, setSoldCelebration] = useState<{
    playerName: string;
    teamName: string;
    shortCode: string;
    franchiseId: string;
    priceLakhs: number;
    acquiredVia: string | null;
  } | null>(null);
  const seenSoldIdsRef = useRef<Set<string> | null>(null);

  const { room, me, teams, currentPlayer, queue, skippedTeamIds } = snapshot;

  // Detect newly sold players and trigger waving franchise flag + synthesized franchise theme
  useEffect(() => {
    const soldNow = queue.filter((q) => q.status === 'SOLD' && q.soldToTeamId);
    if (seenSoldIdsRef.current === null) {
      seenSoldIdsRef.current = new Set(soldNow.map((q) => q.id));
      return;
    }

    const newlySold = soldNow.filter((q) => !seenSoldIdsRef.current!.has(q.id));
    for (const q of soldNow) {
      seenSoldIdsRef.current.add(q.id);
    }

    if (newlySold.length > 0) {
      const latest = newlySold[newlySold.length - 1];
      const winningTeam = teams.find((t) => t.id === latest.soldToTeamId);
      if (winningTeam && latest.soldPriceLakhs !== null) {
        setSoldCelebration({
          playerName: latest.fullName,
          teamName: winningTeam.displayName,
          shortCode: winningTeam.shortCode,
          franchiseId: winningTeam.franchiseId,
          priceLakhs: latest.soldPriceLakhs,
          acquiredVia: latest.acquiredVia,
        });
        playFranchiseTheme(winningTeam.franchiseId, isMuted);
      }
    }
  }, [queue, teams, isMuted]);

  useEffect(() => {
    setError(null);
  }, [room.lotVersion, room.currentLotIndex]);

  useEffect(() => {
    if (!soldCelebration) return;
    const t = setTimeout(() => setSoldCelebration(null), 3600);
    return () => clearTimeout(t);
  }, [soldCelebration]);
  const myTeam = teams.find((t) => t.id === me.claimedTeamId);
  const highestBidderTeam = teams.find((t) => t.id === room.currentBidderTeamId);
  const rtmEligibleTeam = teams.find((t) => t.id === room.rtmEligibleTeamId);

  const limits = getRuleProfile(room.format).squadLimits;
  const iHaveSkipped = Boolean(myTeam && skippedTeamIds.includes(myTeam.id));
  const iAmHighestBidder = Boolean(myTeam && room.currentBidderTeamId === myTeam.id);

  // Check if my team can legally place the next bid
  const myBidEligibility = useMemo(() => {
    if (!myTeam || !currentPlayer || room.nextLegalBidLakhs === null) {
      return { ok: false, reason: 'Bidding unavailable' };
    }
    if (room.isPaused) return { ok: false, reason: 'Auction paused' };
    if (room.auctionPhase !== 'BIDDING') return { ok: false, reason: 'RTM in progress' };
    if (iAmHighestBidder) return { ok: false, reason: 'You hold the highest bid' };
    return validateTeamPurchaseEligibility(
      myTeam,
      { isOverseas: currentPlayer.isOverseas },
      room.nextLegalBidLakhs,
      room.format
    );
  }, [myTeam, currentPlayer, room.nextLegalBidLakhs, room.isPaused, room.auctionPhase, iAmHighestBidder, room.format]);

  const filteredQueue = useMemo(() => {
    if (poolFilter === 'UPCOMING') {
      return queue.filter((q) => q.status === 'CURRENT' || q.status === 'AVAILABLE');
    }
    if (poolFilter === 'SOLD') {
      return queue.filter((q) => q.status === 'SOLD' || q.status === 'RETAINED');
    }
    if (poolFilter === 'UNSOLD') {
      return queue.filter((q) => q.status === 'UNSOLD');
    }
    return queue;
  }, [queue, poolFilter]);

  const visibleQueue = useMemo(() => {
    if (showAllPool || filteredQueue.length <= 80) return filteredQueue;
    const curIdx = filteredQueue.findIndex((p) => p.status === 'CURRENT');
    if (curIdx > 10) {
      const start = Math.max(0, curIdx - 10);
      return filteredQueue.slice(start, start + 80);
    }
    return filteredQueue.slice(0, 80);
  }, [filteredQueue, showAllPool]);

  async function handleBid() {
    unlockAudioContext();
    if (!myBidEligibility.ok || busy || !currentPlayer) return;
    setError(null);
    setBusy(true);
    onMutationStart?.();
    const reqStartMs = Date.now();
    try {
      const idempotencyKey = `${me.participantId}-${room.currentLotIndex}-${room.lotVersion}-${Date.now()}`;
      const res = await fetch(`/api/rooms/${room.roomCode}/bid`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey,
          expectedLotVersion: room.lotVersion,
          expectedPoolEntryId: currentPlayer.poolEntryId,
          expectedCurrentBidLakhs: room.currentBidLakhs,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.snapshot) {
          onSnapshot(data.snapshot, { reqStartMs, reqEndMs: Date.now() });
        }
        setError(data.error ?? 'Bid rejected.');
      } else {
        onSnapshot(data.snapshot, { reqStartMs, reqEndMs: Date.now() });
        if (data.message) onBanner(data.message);
      }
    } finally {
      onMutationEnd?.();
      setBusy(false);
    }
  }

  async function handleSkip() {
    unlockAudioContext();
    if (busy || iAmHighestBidder || iHaveSkipped || room.isPaused || room.auctionPhase !== 'BIDDING') return;
    setError(null);
    setBusy(true);
    onMutationStart?.();
    const reqStartMs = Date.now();
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/skip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedLotIndex: room.currentLotIndex,
          expectedLotVersion: room.lotVersion,
        }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Could not skip.');
      else {
        onSnapshot(data.snapshot, { reqStartMs, reqEndMs: Date.now() });
        if (data.message) onBanner(data.message);
      }
    } finally {
      onMutationEnd?.();
      setBusy(false);
    }
  }

  async function handleRtmDecision(decision: 'YES' | 'NO') {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/rtm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'RTM action failed.');
      else {
        onSnapshot(data.snapshot);
        if (data.message) onBanner(data.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRtmCounterBid(passWithoutIncrease: boolean) {
    setError(null);
    let counterBidLakhs: number | null = null;
    if (!passWithoutIncrease) {
      const parsed = parseCroresToLakhs(counterInputCr);
      if (parsed === null) {
        setError('Enter a valid amount in ₹ Crores (e.g. 7.50) aligned to ₹5 Lakh steps.');
        return;
      }
      counterBidLakhs = parsed;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/rtm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ counterBidLakhs }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Counter-bid rejected.');
      else {
        setCounterInputCr('');
        onSnapshot(data.snapshot);
        if (data.message) onBanner(data.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminControl(
    action: 'PAUSE' | 'RESUME' | 'SET_TIMER' | 'END_EARLY',
    bidTimerSeconds?: 5 | 10 | 15
  ) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, bidTimerSeconds }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Admin action failed.');
      else {
        setConfirmEndOpen(false);
        onSnapshot(data.snapshot);
        if (data.message) onBanner(data.message);
      }
    } finally {
      setBusy(false);
    }
  }

  const minCounterBidLakhs =
    room.currentBidLakhs !== null
      ? getNextLegalBidLakhs(room.currentBidLakhs, room.currentBidLakhs, room.format)
      : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#070b14] text-slate-100 lg:h-screen lg:overflow-hidden">
      {/* Top Broadcast Bar */}
      <header className="shrink-0 border-b border-slate-800/90 bg-[#0a101d] px-4 py-2.5">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 font-bold text-white">
              <Gavel className="h-4 w-4 text-amber-400" />
              <span className="text-sm sm:text-base">Auction Room</span>
            </div>
            <Badge tone="amber">{room.seasonYear}</Badge>
            <Badge tone="sky">{room.format}</Badge>
            <span className="font-mono text-xs text-slate-400">#{room.roomCode}</span>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                connectionState === 'connected' ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  connectionState === 'connected' ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
              {connectionState === 'connected' ? 'Live Sync' : 'Reconnecting'}
            </span>
          </div>

          {statusBanner && (
            <div className="hidden rounded-md border border-slate-700/80 bg-slate-900/90 px-3 py-1 text-xs text-slate-200 xl:block">
              {statusBanner}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                unlockAudioContext();
                setIsMuted((m) => !m);
              }}
              title={isMuted ? 'Unmute franchise theme audio' : 'Mute franchise theme audio'}
            >
              {isMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
              )}
              {isMuted ? 'Muted' : 'Theme Audio'}
            </Button>

            <Button variant="secondary" size="sm" onClick={() => setShowTeamsModal(true)}>
              <Users className="h-3.5 w-3.5 text-sky-400" />
              All Franchises ({teams.length})
            </Button>

            {me.isAdmin && (
              <>
                <Button
                  variant={room.isPaused ? 'success' : 'secondary'}
                  size="sm"
                  disabled={busy}
                  onClick={() => handleAdminControl(room.isPaused ? 'RESUME' : 'PAUSE')}
                >
                  {room.isPaused ? (
                    <>
                      <Play className="h-3.5 w-3.5" /> Resume
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </>
                  )}
                </Button>

                <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
                  {([5, 10, 15] as const).map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={busy}
                      onClick={() => handleAdminControl('SET_TIMER', sec)}
                      className={`rounded-md px-2 py-1 font-mono font-semibold transition ${
                        room.bidTimerSeconds === sec
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>

                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirmEndOpen(true)}
                >
                  <Square className="h-3 w-3" />
                  End Auction
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Paused, Sold Celebration, or Error Notice */}
      {(room.isPaused || error || soldCelebration) && (
        <div className="shrink-0 space-y-2 px-4 pt-2">
          {soldCelebration && (() => {
            const theme = getFranchiseTheme(soldCelebration.franchiseId);
            return (
              <div
                className="mx-auto flex max-w-[1600px] items-center justify-between gap-4 rounded-xl border px-4 py-2.5 shadow-lg"
                style={{
                  borderColor: `${theme.primaryHex}88`,
                  background: `linear-gradient(90deg, ${theme.primaryHex}22 0%, #0d1424 55%, ${theme.secondaryHex}22 100%)`,
                }}
              >
                <div className="flex items-center gap-4">
                  {/* Animated Waving Franchise Flag */}
                  <div className="relative flex items-end pl-1">
                    <div className="h-11 w-1 rounded-full bg-slate-300 shadow" />
                    <div
                      className="animate-flag-wave relative -ml-0.5 mb-1 flex h-9 w-16 items-center justify-center overflow-hidden rounded-r-md border border-white/25 shadow-md"
                      style={{
                        background: `linear-gradient(135deg, ${theme.primaryHex} 0%, ${theme.primaryHex} 55%, ${theme.secondaryHex} 100%)`,
                      }}
                    >
                      <div className="animate-flag-shimmer pointer-events-none absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent" />
                      <span className="relative z-10 rounded bg-black/45 px-1.5 py-0.5 font-mono text-[11px] font-extrabold tracking-wider text-white">
                        {soldCelebration.shortCode}
                      </span>
                    </div>
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="emerald">SOLD</Badge>
                      {soldCelebration.acquiredVia === 'RTM' && (
                        <Badge tone="amber">RTM MATCHED</Badge>
                      )}
                      <span className="text-sm font-extrabold text-white sm:text-base">
                        {soldCelebration.playerName}
                      </span>
                      <span className="text-xs text-slate-300">to</span>
                      <span className="text-sm font-bold text-amber-300">
                        {soldCelebration.teamName}
                      </span>
                      <span className="font-mono text-sm font-extrabold text-emerald-400">
                        {formatLakhs(soldCelebration.priceLakhs)}
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSoldCelebration(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  aria-label="Dismiss sold banner"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            );
          })()}
          {room.isPaused && (
            <div className="mx-auto max-w-[1600px] rounded-lg border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-xs font-semibold text-amber-200">
              AUCTION PAUSED BY ADMIN — Timer and bidding frozen until resumed.
            </div>
          )}
          {error && (
            <div className="mx-auto max-w-[1600px] rounded-lg border border-red-500/40 bg-red-500/15 px-4 py-2 text-center text-xs text-red-200">
              {error}
            </div>
          )}
        </div>
      )}

      {/* Main 3-Column Viewport Grid */}
      <main className="mx-auto grid w-full max-w-[1600px] flex-1 gap-4 p-4 lg:min-h-0 lg:grid-cols-12">
        {/* LEFT COLUMN: User's Own Franchise */}
        <Card className="flex flex-col p-4 lg:col-span-3 lg:min-h-0">
          {myTeam ? (
            <>
              <div className="border-b border-slate-800 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: myTeam.accentHex }}
                    />
                    <h2 className="text-sm font-bold text-white">{myTeam.displayName}</h2>
                  </div>
                  <Badge tone="amber">{myTeam.shortCode}</Badge>
                </div>
                <div className="mt-1 text-xs text-slate-400">Owner: {myTeam.ownerName}</div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-slate-900/80 p-2.5">
                    <div className="text-[10px] uppercase text-slate-400">Remaining Purse</div>
                    <div className="font-mono text-base font-bold text-emerald-400">
                      {formatLakhs(myTeam.remainingPurseLakhs)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-900/80 p-2.5">
                    <div className="text-[10px] uppercase text-slate-400">Spent</div>
                    <div className="font-mono text-base font-bold text-amber-300">
                      {formatLakhs(myTeam.spentLakhs)}
                    </div>
                  </div>
                </div>

                <div className="mt-2 grid grid-cols-3 gap-1.5 text-center text-[11px]">
                  <div className="rounded bg-slate-900/70 py-1.5">
                    <div className="text-slate-400">Squad</div>
                    <div className="font-mono font-bold text-white">
                      {myTeam.squadCount}/{limits.maxPlayers}
                    </div>
                  </div>
                  <div className="rounded bg-slate-900/70 py-1.5">
                    <div className="text-slate-400">Overseas</div>
                    <div className="font-mono font-bold text-sky-300">
                      {myTeam.overseasCount}/{limits.maxOverseas}
                    </div>
                  </div>
                  <div className="rounded bg-slate-900/70 py-1.5">
                    <div className="text-slate-400">
                      {room.format === 'MEGA' ? 'RTM Left' : 'Slots'}
                    </div>
                    <div className="font-mono font-bold text-amber-300">
                      {room.format === 'MEGA'
                        ? myTeam.rtmCardsRemaining
                        : limits.maxPlayers - myTeam.squadCount}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex justify-between text-[11px] text-slate-400">
                  <span>Indian: {myTeam.squadCount - myTeam.overseasCount}</span>
                  <span>
                    Open Slots: {limits.maxPlayers - myTeam.squadCount} (Min {limits.minPlayers})
                  </span>
                </div>
              </div>

              <div className="mt-3 flex-1 overflow-y-auto pr-1">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Current Squad ({myTeam.squad.length})
                </div>
                {myTeam.squad.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No players signed yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {myTeam.squad.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between rounded-md bg-slate-900/70 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-100">{p.fullName}</div>
                          <div className="text-[10px] text-slate-400">
                            {p.primaryRole}
                            {p.isOverseas ? ' · Overseas' : ''}
                          </div>
                        </div>
                        <span className="ml-2 shrink-0 font-mono font-semibold text-amber-300">
                          {formatLakhs(p.priceLakhs)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="p-4 text-sm text-slate-400">No franchise assigned.</div>
          )}
        </Card>

        {/* CENTER COLUMN: Main Auction Stage */}
        <Card className="flex flex-col justify-between p-5 lg:col-span-5 lg:min-h-0">
          {currentPlayer ? (
            <>
              <div>
                {/* Top Status & Countdown */}
                <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="amber">Lot #{room.currentLotIndex}</Badge>
                    {currentPlayer.auctionSet ? (
                      <Badge tone={currentPlayer.isMarquee ? 'sky' : 'neutral'}>
                        {currentPlayer.auctionSet}
                      </Badge>
                    ) : (
                      currentPlayer.isMarquee && <Badge tone="sky">Marquee</Badge>
                    )}
                    <Badge tone={currentPlayer.isCapped ? 'emerald' : 'neutral'}>
                      {currentPlayer.isCapped ? 'Capped' : 'Uncapped'}
                    </Badge>
                  </div>

                  <AuctionCountdownBadge
                    isPaused={room.isPaused}
                    phaseExpiresAtMs={room.phaseExpiresAtMs}
                    remainingMsOnPause={room.remainingMsOnPause}
                    clockOffsetMs={clockOffsetMs}
                  />
                </div>

                {/* Current Player Card (Strictly Allowed Fields Only) */}
                <div className="py-5 text-center">
                  <h2 className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                    {currentPlayer.fullName}
                  </h2>

                  <div className="mt-4 grid grid-cols-2 gap-3 text-left sm:grid-cols-4">
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                      <div className="text-[10px] uppercase text-slate-400">Nationality</div>
                      <div className="mt-0.5 text-xs font-semibold text-white">
                        {currentPlayer.nationality}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                      <div className="text-[10px] uppercase text-slate-400">Role</div>
                      <div className="mt-0.5 text-xs font-semibold text-white">
                        {currentPlayer.primaryRole}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                      <div className="text-[10px] uppercase text-slate-400">Base Price</div>
                      <div className="mt-0.5 font-mono text-xs font-bold text-amber-300">
                        {formatLakhs(currentPlayer.basePriceLakhs)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                      <div className="text-[10px] uppercase text-slate-400">Prev Franchise</div>
                      <div className="mt-0.5 text-xs font-semibold text-slate-200">
                        {currentPlayer.previousFranchiseCode ?? 'None'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Current Highest Bid Box */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs uppercase tracking-wider text-slate-400">
                        Current Highest Bid
                      </div>
                      <div className="mt-1 font-mono text-3xl font-extrabold text-amber-400">
                        {room.currentBidLakhs !== null
                          ? formatLakhs(room.currentBidLakhs)
                          : 'Opening Bid'}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-xs uppercase tracking-wider text-slate-400">
                        Highest Bidder
                      </div>
                      {highestBidderTeam ? (
                        <div className="mt-1 flex items-center justify-end gap-2">
                          <span
                            className="h-3 w-3 rounded-full"
                            style={{ backgroundColor: highestBidderTeam.accentHex }}
                          />
                          <span className="text-lg font-bold text-white">
                            {highestBidderTeam.displayName}
                          </span>
                        </div>
                      ) : (
                        <div className="mt-1 text-sm text-slate-500">No bids yet</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom Controls: Normal Bidding OR Focused 3-Step RTM Flow */}
              <div className="mt-4 border-t border-slate-800 pt-4">
                {room.auctionPhase === 'BIDDING' ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-3">
                      <Button
                        variant="primary"
                        size="lg"
                        className="col-span-2 py-3.5 text-base"
                        disabled={busy || !myBidEligibility.ok}
                        onClick={handleBid}
                      >
                        <Gavel className="h-5 w-5" />
                        {room.nextLegalBidLakhs !== null
                          ? `Bid ${formatLakhs(room.nextLegalBidLakhs)}`
                          : 'Bid'}
                      </Button>

                      <Button
                        variant="secondary"
                        size="lg"
                        className="py-3.5"
                        disabled={
                          busy ||
                          room.isPaused ||
                          iAmHighestBidder ||
                          iHaveSkipped
                        }
                        onClick={handleSkip}
                      >
                        <SkipForward className="h-4 w-4" />
                        {iHaveSkipped ? 'Skipped' : 'Skip'}
                      </Button>
                    </div>

                    {!myBidEligibility.ok && (
                      <p className="text-center text-xs text-slate-400">
                        {myBidEligibility.reason}
                      </p>
                    )}
                  </div>
                ) : (
                  /* FOCUSED RTM DECISION PANEL */
                  <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                        <ShieldCheck className="h-4 w-4" />
                        Right To Match (RTM)
                      </span>
                      <span className="font-mono text-xs text-amber-200">
                        <AuctionCountdownInline
                          isPaused={room.isPaused}
                          phaseExpiresAtMs={room.phaseExpiresAtMs}
                          remainingMsOnPause={room.remainingMsOnPause}
                          clockOffsetMs={clockOffsetMs}
                        />
                      </span>
                    </div>

                    {room.auctionPhase === 'RTM_ASK_ORIGINAL' && (
                      <div>
                        <p className="text-sm font-medium text-white">
                          Do you want to exercise your RTM for {currentPlayer.fullName}? (
                          {rtmEligibleTeam?.displayName})
                        </p>
                        {myTeam?.id === room.rtmEligibleTeamId ? (
                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <Button
                              variant="success"
                              disabled={busy}
                              onClick={() => handleRtmDecision('YES')}
                            >
                              Yes
                            </Button>
                            <Button
                              variant="danger"
                              disabled={busy}
                              onClick={() => handleRtmDecision('NO')}
                            >
                              No
                            </Button>
                          </div>
                        ) : (
                          <p className="mt-2 text-xs text-slate-300">
                            Waiting for {rtmEligibleTeam?.displayName} to decide...
                          </p>
                        )}
                      </div>
                    )}

                    {room.auctionPhase === 'RTM_COUNTER_BID' && (
                      <div>
                        <p className="text-sm font-medium text-white">
                          {rtmEligibleTeam?.displayName} exercised RTM!{' '}
                          {highestBidderTeam?.displayName} gets one counter-bid opportunity.
                        </p>
                        {myTeam?.id === room.currentBidderTeamId ? (
                          <div className="mt-3 space-y-2">
                            <div className="flex gap-2">
                              <Input
                                type="number"
                                step="0.05"
                                min="0.05"
                                placeholder={
                                  minCounterBidLakhs
                                    ? `Min ${(minCounterBidLakhs / 100).toFixed(2)} Cr`
                                    : 'Amount in Cr'
                                }
                                value={counterInputCr}
                                onChange={(e) => setCounterInputCr(e.target.value)}
                              />
                              <Button
                                variant="primary"
                                disabled={busy}
                                onClick={() => handleRtmCounterBid(false)}
                              >
                                Submit Bid (Cr)
                              </Button>
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              className="w-full"
                              disabled={busy}
                              onClick={() => handleRtmCounterBid(true)}
                            >
                              Keep Current Bid ({formatLakhs(room.currentBidLakhs)})
                            </Button>
                          </div>
                        ) : (
                          <p className="mt-2 text-xs text-slate-300">
                            Waiting for {highestBidderTeam?.displayName} to enter a counter-bid...
                          </p>
                        )}
                      </div>
                    )}

                    {room.auctionPhase === 'RTM_FINAL_MATCH' && (
                      <div>
                        <p className="mb-1 text-xs text-slate-300">
                          {(room.rtmCounterBidLakhs ?? room.currentBidLakhs ?? 0) >
                          (room.currentBidLakhs ?? 0)
                            ? `${highestBidderTeam?.displayName} raised counter-bid from ${formatLakhs(room.currentBidLakhs)} to ${formatLakhs(room.rtmCounterBidLakhs)}.`
                            : `${highestBidderTeam?.displayName} kept the bid at ${formatLakhs(room.currentBidLakhs)} (no raise).`}
                        </p>
                        <p className="text-sm font-medium text-white">
                          Final RTM Match: Does {rtmEligibleTeam?.displayName} want to match{' '}
                          <span className="font-mono font-bold text-amber-300">
                            {formatLakhs(room.rtmCounterBidLakhs ?? room.currentBidLakhs)}
                          </span>
                          ?
                        </p>
                        {myTeam?.id === room.rtmEligibleTeamId ? (
                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <Button
                              variant="success"
                              disabled={busy}
                              onClick={() => handleRtmDecision('YES')}
                            >
                              Yes, match
                            </Button>
                            <Button
                              variant="danger"
                              disabled={busy}
                              onClick={() => handleRtmDecision('NO')}
                            >
                              No, decline
                            </Button>
                          </div>
                        ) : (
                          <p className="mt-2 text-xs text-slate-300">
                            Waiting for {rtmEligibleTeam?.displayName} to match or decline...
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-sm text-slate-400">
              Loading next player...
            </div>
          )}
        </Card>

        {/* RIGHT COLUMN: Upcoming Player Pool (Exact Order) */}
        <Card className="flex flex-col p-4 lg:col-span-4 lg:min-h-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <h2 className="text-sm font-bold text-white">Player Pool ({queue.length})</h2>
            <div className="flex gap-1 text-[11px]">
              {(['ALL', 'UPCOMING', 'SOLD', 'UNSOLD'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPoolFilter(tab)}
                  className={`rounded-md px-2 py-1 font-semibold transition ${
                    poolFilter === tab
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {tab === 'ALL'
                    ? 'All'
                    : tab === 'UPCOMING'
                      ? 'Upcoming'
                      : tab === 'SOLD'
                        ? 'Sold'
                        : 'Unsold'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
            {visibleQueue.map((p) => {
              const isCurrent = p.status === 'CURRENT';
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                    isCurrent
                      ? 'border-amber-500/70 bg-amber-500/15'
                      : p.status === 'SOLD' || p.status === 'RETAINED'
                        ? 'border-emerald-500/20 bg-slate-900/50'
                        : p.status === 'UNSOLD'
                          ? 'border-slate-800/60 bg-slate-900/30 opacity-65'
                          : 'border-slate-800/90 bg-slate-900/80'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-slate-500">
                        #{p.queueOrder}
                      </span>
                      <span className="truncate font-semibold text-white">{p.fullName}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {p.auctionSet ? `${p.auctionSet} · ` : `${p.primaryRole} · `}
                      {p.nationality} &middot; Base {formatLakhs(p.basePriceLakhs)}
                    </div>
                  </div>

                  <div className="ml-2 shrink-0 text-right">
                    {isCurrent ? (
                      <Badge tone="amber">LIVE</Badge>
                    ) : p.status === 'SOLD' ? (
                      <div>
                        <Badge tone="emerald">
                          {p.soldToTeamCode} {formatLakhs(p.soldPriceLakhs)}
                        </Badge>
                      </div>
                    ) : p.status === 'RETAINED' ? (
                      <Badge tone="sky">RETAINED</Badge>
                    ) : p.status === 'UNSOLD' ? (
                      <Badge tone="neutral">UNSOLD</Badge>
                    ) : (
                      <Badge tone="neutral">UPCOMING</Badge>
                    )}
                  </div>
                </div>
              );
            })}
            {filteredQueue.length > 80 && (
              <button
                type="button"
                onClick={() => setShowAllPool((v) => !v)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900/70 py-2 text-center text-xs font-medium text-amber-300 hover:bg-slate-800"
              >
                {showAllPool
                  ? 'Show focused 80 around current lot'
                  : `Show all ${filteredQueue.length} players`}
              </button>
            )}
          </div>
        </Card>
      </main>

      {/* Separate Teams / Franchises Modal View */}
      {showTeamsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <Card className="flex max-h-[88vh] w-full max-w-6xl flex-col p-5">
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold text-white">
                  All Franchises — Live Squads &amp; Purses
                </h2>
                <p className="text-xs text-slate-400">
                  Real-time overview of every human and computer-controlled franchise.
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowTeamsModal(false)}>
                <X className="h-4 w-4" />
                Close
              </Button>
            </div>

            <div className="grid flex-1 gap-4 overflow-y-auto pr-1 md:grid-cols-2">
              {teams.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"
                >
                  <div className="mb-2 flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: t.accentHex }}
                        />
                        <span className="font-bold text-white">{t.displayName}</span>
                        <Badge tone={t.isAi ? 'neutral' : 'sky'}>{t.ownerName}</Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-400">
                        <span>Squad: {t.squadCount}/25</span>
                        <span>Overseas: {t.overseasCount}/8</span>
                        <span>Spent: {formatLakhs(t.spentLakhs)}</span>
                        <span className="text-emerald-400">
                          Left: {formatLakhs(t.remainingPurseLakhs)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {t.squad.length === 0 ? (
                    <div className="py-3 text-center text-xs text-slate-500">No players yet</div>
                  ) : (
                    <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                      {t.squad.map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between rounded bg-slate-950/60 px-2.5 py-1 text-xs"
                        >
                          <span className="text-slate-200">
                            {s.fullName}{' '}
                            <span className="text-[10px] text-slate-400">({s.primaryRole})</span>
                          </span>
                          <span className="font-mono font-semibold text-amber-300">
                            {formatLakhs(s.priceLakhs)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* Confirm End Auction Early Modal */}
      {confirmEndOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <Card className="w-full max-w-md p-6">
            <h3 className="text-lg font-bold text-white">End Auction Early?</h3>
            <p className="mt-2 text-xs text-slate-300">
              All completed purchases will be preserved. Computer-controlled franchises will
              automatically complete their squads from remaining unsold/available players within
              purse and overseas rules. Human squads will not be modified.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmEndOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => handleAdminControl('END_EARLY')}
              >
                End Auction Now
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
