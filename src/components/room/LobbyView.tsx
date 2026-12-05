'use client';

import React, { useState } from 'react';
import { Check, Copy, Crown, Play, Users } from 'lucide-react';
import type { RoomSnapshot } from '@/types/auction';
import { Badge, Button, Card } from '@/components/ui/primitives';

export function LobbyView({
  snapshot,
  onSnapshot,
}: {
  snapshot: RoomSnapshot;
  onSnapshot: (s: RoomSnapshot) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const { room, me, participants, teams } = snapshot;
  const myParticipant = participants.find((p) => p.id === me.participantId);
  const allClaimed = participants.every((p) => p.claimedTeamId !== null);

  async function handleCopyCode() {
    try {
      const shareText = `${window.location.origin}/?code=${room.roomCode}`;
      await navigator.clipboard.writeText(room.roomCode);
      void shareText;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  }

  async function handleClaim(teamId: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Failed to claim franchise.');
      else onSnapshot(data.snapshot);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleReady() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/ready`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isReady: !(myParticipant?.isReady ?? false) }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Failed to update ready state.');
      else onSnapshot(data.snapshot);
    } finally {
      setBusy(false);
    }
  }

  async function handleStartAuction() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/start`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? 'Failed to start auction.');
      else onSnapshot(data.snapshot);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      {/* Top Room Banner */}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="amber">{room.seasonYear} Season</Badge>
              <Badge tone="sky">{room.format} Auction</Badge>
              <Badge tone="neutral">{room.bidTimerSeconds}s Timer</Badge>
              <Badge tone="emerald">₹130 Cr Purse</Badge>
            </div>
            <h1 className="mt-2 text-xl font-bold text-white">Auction Lobby</h1>
            <p className="text-xs text-slate-400">
              Select your franchise below. Unclaimed franchises become computer-controlled when the
              admin starts the auction.
            </p>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Private Room Code
              </div>
              <div className="font-mono text-2xl font-bold tracking-widest text-amber-400">
                {room.roomCode}
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={handleCopyCode}>
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy Code'}
            </Button>
          </div>
        </div>
      </Card>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Franchise Grid */}
        <div className="lg:col-span-8">
          <Card className="p-5">
            <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-slate-300">
              Select Franchise ({teams.length} Participating in {room.seasonYear})
            </h2>

            <div className="grid gap-3 sm:grid-cols-2">
              {teams.map((t) => {
                const isMine = t.id === me.claimedTeamId;
                const isClaimedByOther = Boolean(t.ownerParticipantId && !isMine);
                return (
                  <div
                    key={t.id}
                    className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                      isMine
                        ? 'border-amber-500/70 bg-amber-500/10'
                        : isClaimedByOther
                          ? 'border-slate-800 bg-slate-900/50 opacity-85'
                          : 'border-slate-800 bg-slate-900/80 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className="h-3 w-3 rounded-full"
                            style={{ backgroundColor: t.accentHex }}
                          />
                          <span className="font-semibold text-white">{t.displayName}</span>
                        </div>
                        <div className="mt-1 font-mono text-xs text-slate-400">{t.shortCode}</div>
                      </div>

                      {isMine ? (
                        <Badge tone="amber">Your Team</Badge>
                      ) : isClaimedByOther ? (
                        <Badge tone="sky">{t.ownerName}</Badge>
                      ) : (
                        <Badge tone="neutral">Unclaimed (AI)</Badge>
                      )}
                    </div>

                    <div className="mt-4">
                      <Button
                        size="sm"
                        variant={isMine ? 'secondary' : 'primary'}
                        className="w-full"
                        disabled={busy || isMine || isClaimedByOther}
                        onClick={() => handleClaim(t.id)}
                      >
                        {isMine
                          ? 'Claimed'
                          : isClaimedByOther
                            ? `Owned by ${t.ownerName}`
                            : 'Claim Franchise'}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Participants & Controls */}
        <div className="space-y-4 lg:col-span-4">
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-sky-400" />
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Participants ({participants.length})
                </h2>
              </div>
            </div>

            <div className="space-y-2">
              {participants.map((p) => {
                const claimed = teams.find((t) => t.id === p.claimedTeamId);
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold text-white">
                        {p.displayName}
                        {p.isAdmin && <Crown className="h-3.5 w-3.5 text-amber-400" />}
                        {p.id === me.participantId && (
                          <span className="text-slate-400">(You)</span>
                        )}
                      </div>
                      <div className="text-slate-400">
                        {claimed ? claimed.displayName : 'No franchise selected'}
                      </div>
                    </div>
                    <Badge tone={p.isReady ? 'emerald' : 'neutral'}>
                      {p.isReady ? 'Ready' : 'Waiting'}
                    </Badge>
                  </div>
                );
              })}
            </div>

            <div className="mt-5 space-y-2.5">
              <Button
                variant={myParticipant?.isReady ? 'secondary' : 'success'}
                className="w-full"
                disabled={busy}
                onClick={handleToggleReady}
              >
                {myParticipant?.isReady ? 'Mark Not Ready' : 'Mark Ready'}
              </Button>

              {me.isAdmin && (
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={busy || !allClaimed}
                  onClick={handleStartAuction}
                >
                  <Play className="h-4 w-4" />
                  Start Auction
                </Button>
              )}

              {me.isAdmin && !allClaimed && (
                <p className="text-center text-xs text-amber-300/90">
                  All participants must claim a franchise before starting.
                </p>
              )}
            </div>
          </Card>

          {room.poolCoverageNote && (
            <Card className="p-4 text-xs text-slate-400">
              <strong className="text-slate-200">Historical Dataset Note:</strong>{' '}
              {room.poolCoverageNote}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
