'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  DoorClosed,
  History,
} from 'lucide-react';
import { getRuleProfile } from '@/config/auction-rules';
import { formatLakhs } from '@/lib/money';
import type { RoomSnapshot } from '@/types/auction';
import { Badge, Button, Card } from '@/components/ui/primitives';

export function ResultsView({
  snapshot,
  onSnapshot,
}: {
  snapshot: RoomSnapshot;
  onSnapshot: (s: RoomSnapshot) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [savedHistoryId, setSavedHistoryId] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { room, me, teams, participants, queue } = snapshot;
  const minRequired = getRuleProfile(room.format).squadLimits.minPlayers;

  const totalSold = queue.filter((q) => q.status === 'SOLD').length;
  const totalUnsold = queue.filter((q) => q.status === 'UNSOLD').length;
  const totalPurchases = teams.reduce((acc, t) => acc + t.squadCount, 0);
  const totalSpentLakhs = teams.reduce((acc, t) => acc + t.spentLakhs, 0);
  const aiCount = teams.filter((t) => t.isAi).length;

  async function handleSaveToHistory() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}/save`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Failed to save auction history.');
      } else {
        setSavedHistoryId(data.historyId);
        onSnapshot(data.snapshot);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseRoom() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/rooms/${room.roomCode}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? 'Failed to close room.');
      } else {
        router.push('/');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header & Admin Save/Close Bar */}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Badge tone="emerald">Auction Completed</Badge>
              <Badge tone="amber">{room.seasonYear}</Badge>
              <Badge tone="sky">{room.format} Format</Badge>
              <span className="font-mono text-xs text-slate-400">#{room.roomCode}</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-white">Final Auction Results</h1>
            <p className="text-xs text-slate-400">
              Review all final squads and spending below. Save this auction to archive it in
              permanent view-only Auction History.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {room.isSaved || savedHistoryId ? (
              <Link
                href={savedHistoryId ? `/history/${savedHistoryId}` : '/history'}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-300 hover:bg-emerald-500/25"
              >
                <History className="h-4 w-4" />
                Saved — View in History
              </Link>
            ) : me.isAdmin ? (
              <Button variant="primary" disabled={busy} onClick={handleSaveToHistory}>
                <Archive className="h-4 w-4" />
                Save to Auction History
              </Button>
            ) : (
              <Badge tone="neutral">Waiting for admin to save or close</Badge>
            )}

            {me.isAdmin && !confirmClose && (
              <Button variant="secondary" disabled={busy} onClick={() => setConfirmClose(true)}>
                <DoorClosed className="h-4 w-4" />
                Close Room
              </Button>
            )}

            {me.isAdmin && confirmClose && (
              <div className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5">
                <span className="text-xs text-red-200">
                  {room.isSaved ? 'Close active room?' : 'Unsaved room will be deleted!'}
                </span>
                <Button variant="danger" size="sm" disabled={busy} onClick={handleCloseRoom}>
                  Confirm
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmClose(false)}>
                  Cancel
                </Button>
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

      {/* Overall Auction Statistics */}
      <Card className="p-5">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <div className="text-xs text-slate-400">Players Sold</div>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-400">{totalSold}</div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Players Unsold</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-300">{totalUnsold}</div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Total Squad Signings</div>
            <div className="mt-1 font-mono text-xl font-bold text-white">{totalPurchases}</div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Total Spent</div>
            <div className="mt-1 font-mono text-xl font-bold text-amber-300">
              {formatLakhs(totalSpentLakhs)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Human Participants</div>
            <div className="mt-1 font-mono text-xl font-bold text-sky-300">
              {participants.length}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">AI Franchises</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-300">{aiCount}</div>
          </div>
        </div>
      </Card>

      {/* Every Participating Franchise Squad */}
      <div className="grid gap-5 lg:grid-cols-2">
        {teams.map((t) => {
          const meetsMin = t.squadCount >= minRequired;
          return (
            <Card key={t.id} className="p-5">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: t.accentHex }}
                    />
                    <h2 className="text-base font-bold text-white">{t.displayName}</h2>
                    <Badge tone={t.isAi ? 'neutral' : 'sky'}>{t.ownerName}</Badge>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                    <span>
                      Squad: <strong className="text-white">{t.squadCount}/25</strong>
                    </span>
                    <span>
                      Overseas: <strong className="text-white">{t.overseasCount}/8</strong>
                    </span>
                    <span>
                      Spent:{' '}
                      <strong className="font-mono text-amber-300">
                        {formatLakhs(t.spentLakhs)}
                      </strong>
                    </span>
                    <span>
                      Purse Left:{' '}
                      <strong className="font-mono text-emerald-400">
                        {formatLakhs(t.remainingPurseLakhs)}
                      </strong>
                    </span>
                  </div>
                </div>

                {meetsMin ? (
                  <Badge tone="emerald">
                    <CheckCircle2 className="h-3 w-3" />
                    Min {minRequired} Met
                  </Badge>
                ) : (
                  <Badge tone="crimson">
                    <AlertTriangle className="h-3 w-3" />
                    Below Min {minRequired}
                  </Badge>
                )}
              </div>

              {t.squad.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">No players acquired.</p>
              ) : (
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {t.squad.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between rounded-md bg-slate-900/60 px-3 py-1.5 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-100">{p.fullName}</span>
                        <span className="text-slate-400">{p.primaryRole}</span>
                        {p.isOverseas && <Badge tone="sky">OS</Badge>}
                        {p.acquiredVia !== 'AUCTION' && (
                          <Badge tone="neutral">{p.acquiredVia}</Badge>
                        )}
                      </div>
                      <span className="font-mono font-semibold text-amber-300">
                        {formatLakhs(p.priceLakhs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
