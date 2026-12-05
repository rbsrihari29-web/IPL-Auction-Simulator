'use client';

import React, { useMemo, useState } from 'react';
import { Lock, Play, ShieldAlert } from 'lucide-react';
import { getRuleProfile } from '@/config/auction-rules';
import { formatLakhs } from '@/lib/money';
import { validateAndComputeRetentions } from '@/lib/rules-engine';
import type { PreviousSquadEligiblePlayerDTO, RoomSnapshot } from '@/types/auction';
import { Badge, Button, Card } from '@/components/ui/primitives';

export function RetentionView({
  snapshot,
  onSnapshot,
}: {
  snapshot: RoomSnapshot;
  onSnapshot: (s: RoomSnapshot) => void;
}) {
  const { room, me, teams, myEligibleRetentions, mySelectedRetentionIds } = snapshot;
  const myTeam = teams.find((t) => t.id === me.claimedTeamId);

  const [selectedIds, setSelectedIds] = useState<string[]>(mySelectedRetentionIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ruleProfile = useMemo(() => getRuleProfile(room.format), [room.format]);

  const eligMap = useMemo(
    () => new Map(myEligibleRetentions.map((p) => [p.playerId, p])),
    [myEligibleRetentions]
  );

  // Preserve click/selection order so preview matches server submitRetentions exactly.
  const pickedPlayers = useMemo(
    () =>
      selectedIds
        .map((id) => eligMap.get(id))
        .filter((p): p is PreviousSquadEligiblePlayerDTO => Boolean(p)),
    [selectedIds, eligMap]
  );

  const preview = useMemo(() => {
    return validateAndComputeRetentions(
      pickedPlayers.map((p) => ({
        playerId: p.playerId,
        isCapped: p.isCapped,
        isOverseas: p.isOverseas,
        contractSalaryLakhs: p.contractSalaryLakhs,
        salaryStatus: p.salaryStatus,
      })),
      room.format,
      room.seasonYear
    );
  }, [pickedPlayers, room.format, room.seasonYear]);

  // Compute exact slot & fee assignment for every selected player even when limits are exceeded.
  const megaSelectionBreakdown = useMemo(() => {
    const slabs = ruleProfile.retention.cappedDeductionSlabsLakhs ?? [1800, 1400, 1100, 1800, 1400];
    const uncappedCost = ruleProfile.retention.uncappedDeductionLakhs ?? 400;
    const maxCapped = ruleProfile.retention.maxCapped ?? slabs.length;
    const maxUncapped = ruleProfile.retention.maxUncapped ?? 2;

    const assignedByPlayerId = new Map<
      string,
      {
        retentionSlot: number | null;
        deductionLakhs: number;
        overLimit: boolean;
      }
    >();

    let cappedCount = 0;
    let uncappedCount = 0;
    let totalDeductionLakhs = 0;

    for (const p of pickedPlayers) {
      if (room.format === 'MINI') {
        const fee = Math.max(0, Math.round(p.contractSalaryLakhs));
        totalDeductionLakhs += fee;
        assignedByPlayerId.set(p.playerId, {
          retentionSlot: null,
          deductionLakhs: fee,
          overLimit: false,
        });
      } else if (p.isCapped) {
        const slotIdx = cappedCount;
        cappedCount++;
        const overLimit = cappedCount > maxCapped;
        const fee = slabs[slotIdx] ?? slabs[slabs.length - 1];
        totalDeductionLakhs += fee;
        assignedByPlayerId.set(p.playerId, {
          retentionSlot: slotIdx + 1,
          deductionLakhs: fee,
          overLimit,
        });
      } else {
        uncappedCount++;
        const overLimit = uncappedCount > maxUncapped;
        totalDeductionLakhs += uncappedCost;
        assignedByPlayerId.set(p.playerId, {
          retentionSlot: null,
          deductionLakhs: uncappedCost,
          overLimit,
        });
      }
    }

    const nextCappedSlot = cappedCount < maxCapped ? cappedCount + 1 : null;
    const nextCappedFeeLakhs =
      nextCappedSlot !== null ? (slabs[nextCappedSlot - 1] ?? slabs[slabs.length - 1]) : null;

    return {
      assignedByPlayerId,
      cappedCount,
      uncappedCount,
      maxCapped,
      maxUncapped,
      uncappedCost,
      nextCappedSlot,
      nextCappedFeeLakhs,
      totalDeductionLakhs,
    };
  }, [pickedPlayers, room.format, ruleProfile]);

  function togglePlayer(playerId: string) {
    if (myTeam?.retentionsLocked) return;
    setError(null);
    setSelectedIds((prev) =>
      prev.includes(playerId) ? prev.filter((id) => id !== playerId) : [...prev, playerId]
    );
  }

  async function handleLockRetentions() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/retentions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'LOCK', playerIds: selectedIds }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Failed to lock retentions.');
      else onSnapshot(data.snapshot);
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminProceed() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/retentions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'PROCEED_ALL' }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Failed to start live bidding.');
      else onSnapshot(data.snapshot);
    } finally {
      setBusy(false);
    }
  }

  const humanTeams = teams.filter((t) => !t.isAi);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Badge tone="amber">{room.seasonYear}</Badge>
              <Badge tone="sky">{room.format} Rules</Badge>
              <Badge tone="neutral">Pre-Auction Retentions</Badge>
            </div>
            <h1 className="mt-2 text-xl font-bold text-white">
              {myTeam?.displayName} — Retention Selection
            </h1>
            <p className="text-xs text-slate-400">
              {room.format === 'MEGA'
                ? 'Select up to 6 players from your previous-season squad (max 5 capped, max 2 uncapped). Capped slabs: ₹18, ₹14, ₹11, ₹18, ₹14 Cr; Uncapped: ₹4 Cr. Unused slots become RTM cards.'
                : 'Select players to retain from your previous-season squad at their existing contract salary (deducted once from your ₹130 Cr purse). No Mega slabs or RTM cards apply.'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-right">
            <div className="text-[11px] uppercase text-slate-400">Projected Purse After Retentions</div>
            <div className="font-mono text-xl font-bold text-emerald-400">
              {preview.ok ? formatLakhs(preview.remainingPurseLakhs) : 'Invalid'}
            </div>
            {preview.ok && room.format === 'MEGA' && (
              <div className="text-xs text-amber-300">
                RTM Cards: {preview.rtmCardsTotal}
              </div>
            )}
          </div>
        </div>
      </Card>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {!preview.ok && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{preview.reason}</span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Eligible previous-season squad */}
        <div className="lg:col-span-8">
          <Card className="p-5">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-300">
              {room.seasonYear - 1} Squad Eligible for Retention ({myEligibleRetentions.length})
            </h2>

            {myEligibleRetentions.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-6 text-center text-sm text-slate-400">
                No previous-season squad exists for {myTeam?.displayName} entering {room.seasonYear}{' '}
                (e.g. expansion franchise). Lock 0 retentions to proceed with full ₹130 Cr purse
                {room.format === 'MEGA' ? ' and 6 RTM cards' : ''}.
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {myEligibleRetentions.map((p) => {
                  const checked = selectedIds.includes(p.playerId);
                  const assigned = megaSelectionBreakdown.assignedByPlayerId.get(p.playerId);
                  return (
                    <button
                      type="button"
                      key={p.playerId}
                      disabled={myTeam?.retentionsLocked}
                      onClick={() => togglePlayer(p.playerId)}
                      className={`flex items-center justify-between gap-2 rounded-lg border p-3 text-left transition ${
                        checked
                          ? 'border-amber-500 bg-amber-500/15'
                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                      } disabled:cursor-not-allowed disabled:opacity-70`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-white">{p.fullName}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span>{p.primaryRole}</span>
                          <span>&middot;</span>
                          <span>{p.nationality}</span>
                          <Badge tone={p.isCapped ? 'amber' : 'neutral'}>
                            {p.isCapped ? 'Capped' : 'Uncapped'}
                          </Badge>
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        {room.format === 'MINI' ? (
                          <>
                            <div className="font-mono text-xs font-bold text-amber-300">
                              {formatLakhs(p.contractSalaryLakhs)}
                            </div>
                            <div className="text-[10px] text-slate-500">{p.salaryStatus}</div>
                          </>
                        ) : checked && assigned ? (
                          <>
                            <div
                              className={`font-mono text-xs font-bold ${
                                assigned.overLimit ? 'text-red-300' : 'text-emerald-300'
                              }`}
                            >
                              {formatLakhs(assigned.deductionLakhs)}
                            </div>
                            <div className="text-[10px] text-amber-200/80">
                              {assigned.overLimit
                                ? 'Over Limit'
                                : assigned.retentionSlot !== null
                                  ? `Slot ${assigned.retentionSlot}`
                                  : 'Uncapped'}{' '}
                              &middot; Prev {formatLakhs(p.contractSalaryLakhs)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-mono text-xs font-bold text-amber-300">
                              {formatLakhs(p.contractSalaryLakhs)}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {p.isCapped
                                ? megaSelectionBreakdown.nextCappedSlot !== null &&
                                  megaSelectionBreakdown.nextCappedFeeLakhs !== null
                                  ? `Slot ${megaSelectionBreakdown.nextCappedSlot}: ${formatLakhs(megaSelectionBreakdown.nextCappedFeeLakhs)}`
                                  : `Max ${megaSelectionBreakdown.maxCapped} Capped`
                                : megaSelectionBreakdown.uncappedCount <
                                    megaSelectionBreakdown.maxUncapped
                                  ? `Retain: ${formatLakhs(megaSelectionBreakdown.uncappedCost)}`
                                  : `Max ${megaSelectionBreakdown.maxUncapped} Uncapped`}
                            </div>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Status & Lock Controls */}
        <div className="space-y-4 lg:col-span-4">
          {pickedPlayers.length > 0 && (
            <Card className="p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Selected Retentions ({pickedPlayers.length})
                </h2>
                <span className="font-mono text-xs font-bold text-amber-300">
                  -{formatLakhs(megaSelectionBreakdown.totalDeductionLakhs)}
                </span>
              </div>
              <div className="space-y-2">
                {pickedPlayers.map((p) => {
                  const assigned = megaSelectionBreakdown.assignedByPlayerId.get(p.playerId);
                  return (
                    <div
                      key={p.playerId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-white">{p.fullName}</div>
                        <div className="text-[11px] text-slate-400">
                          {room.format === 'MEGA'
                            ? assigned?.retentionSlot !== null && assigned?.retentionSlot !== undefined
                              ? `Retention Slot ${assigned.retentionSlot}`
                              : 'Uncapped Slot'
                            : 'Existing Contract'}{' '}
                          &middot; Prev {formatLakhs(p.contractSalaryLakhs)}
                        </div>
                      </div>
                      <div
                        className={`shrink-0 font-mono text-xs font-bold ${
                          assigned?.overLimit ? 'text-red-300' : 'text-emerald-300'
                        }`}
                      >
                        {assigned ? formatLakhs(assigned.deductionLakhs) : formatLakhs(p.contractSalaryLakhs)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-300">
              Human Franchise Status
            </h2>
            <div className="space-y-2">
              {humanTeams.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-white">{t.displayName}</div>
                    <div className="text-slate-400">{t.ownerName}</div>
                  </div>
                  <Badge tone={t.retentionsLocked ? 'emerald' : 'neutral'}>
                    {t.retentionsLocked ? `Locked (${t.squadCount})` : 'Selecting'}
                  </Badge>
                </div>
              ))}
            </div>

            <div className="mt-5 space-y-2.5">
              <Button
                variant={myTeam?.retentionsLocked ? 'secondary' : 'primary'}
                className="w-full"
                disabled={busy || !preview.ok || Boolean(myTeam?.retentionsLocked)}
                onClick={handleLockRetentions}
              >
                <Lock className="h-4 w-4" />
                {myTeam?.retentionsLocked
                  ? 'Retentions Locked — Waiting for Others'
                  : `Lock ${selectedIds.length} Retention${selectedIds.length === 1 ? '' : 's'}`}
              </Button>

              {me.isAdmin && (
                <Button
                  variant="success"
                  className="w-full"
                  disabled={busy}
                  onClick={handleAdminProceed}
                >
                  <Play className="h-4 w-4" />
                  Start Live Bidding Now
                </Button>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
