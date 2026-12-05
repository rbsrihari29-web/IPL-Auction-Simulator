'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, AlertTriangle } from 'lucide-react';
import { formatLakhs } from '@/lib/money';
import type { SavedHistoryRecord } from '@/types/auction';
import { Badge, Card } from '@/components/ui/primitives';

export default function HistoryDetailPage() {
  const params = useParams<{ id: string }>();
  const [record, setRecord] = useState<SavedHistoryRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/history/${params.id}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setRecord(data.record);
      })
      .catch(() => setError('Failed to load auction archive.'))
      .finally(() => setLoading(false));
  }, [params.id]);

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100">
      <header className="border-b border-slate-800 bg-[#0a101d]/90">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/history"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All History
            </Link>
            <h1 className="text-lg font-bold text-white">
              {record
                ? `${record.seasonYear} ${record.format} Auction — Room #${record.roomCode}`
                : 'Saved Auction Record'}
            </h1>
          </div>
          <Badge tone="neutral">Read-Only Final Archive</Badge>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {loading ? (
          <Card className="p-8 text-center text-sm text-slate-400">Loading record...</Card>
        ) : error || !record ? (
          <Card className="border-red-500/40 p-6 text-sm text-red-300">
            {error ?? 'Record not found.'}
          </Card>
        ) : (
          <div className="space-y-6">
            {/* Overall Statistics */}
            <Card className="p-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <div className="text-xs text-slate-400">Year &amp; Format</div>
                  <div className="mt-1 font-semibold text-white">
                    {record.seasonYear} &middot; {record.format}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Players Sold</div>
                  <div className="mt-1 font-mono text-lg font-bold text-emerald-400">
                    {record.summary.totalPlayersSold}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Players Unsold</div>
                  <div className="mt-1 font-mono text-lg font-bold text-slate-300">
                    {record.summary.totalPlayersUnsold}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Total Squad Signings</div>
                  <div className="mt-1 font-mono text-lg font-bold text-white">
                    {record.summary.totalPurchases}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Total Spent</div>
                  <div className="mt-1 font-mono text-lg font-bold text-amber-300">
                    {formatLakhs(record.summary.totalSpentLakhs)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">Humans / AI</div>
                  <div className="mt-1 font-mono text-lg font-bold text-sky-300">
                    {record.summary.humanParticipantsCount} / {record.summary.aiFranchisesCount}
                  </div>
                </div>
              </div>
            </Card>

            {/* Participating Users */}
            <Card className="p-5">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">
                Participants
              </h2>
              <div className="flex flex-wrap gap-2">
                {record.summary.participants.map((p, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-white">{p.displayName}</span>{' '}
                    <span className="text-slate-400">&rarr; {p.franchiseName}</span>
                    {p.isAdmin && (
                      <Badge tone="amber" className="ml-2">
                        Admin
                      </Badge>
                    )}
                  </div>
                ))}
              </div>
            </Card>

            {/* Final Franchise Squads */}
            <div className="grid gap-5 lg:grid-cols-2">
              {record.summary.franchises.map((f) => (
                <Card key={f.franchiseId} className="p-5">
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-slate-800 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-bold text-white">{f.displayName}</h3>
                        <Badge tone={f.isAi ? 'neutral' : 'sky'}>{f.ownerLabel}</Badge>
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-xs text-slate-400">
                        <span>
                          Squad: <strong className="text-white">{f.squadSize}/25</strong>
                        </span>
                        <span>
                          Overseas: <strong className="text-white">{f.overseasCount}/8</strong>
                        </span>
                        <span>
                          Spent:{' '}
                          <strong className="font-mono text-amber-300">
                            {formatLakhs(f.spentLakhs)}
                          </strong>
                        </span>
                        <span>
                          Left:{' '}
                          <strong className="font-mono text-emerald-400">
                            {formatLakhs(f.remainingPurseLakhs)}
                          </strong>
                        </span>
                      </div>
                    </div>

                    {f.meetsMinimumSquad ? (
                      <Badge tone="emerald">
                        <CheckCircle2 className="h-3 w-3" />
                        Min 18 Met
                      </Badge>
                    ) : (
                      <Badge tone="crimson">
                        <AlertTriangle className="h-3 w-3" />
                        Below Min 18
                      </Badge>
                    )}
                  </div>

                  {f.squad.length === 0 ? (
                    <p className="py-4 text-center text-xs text-slate-500">No players acquired.</p>
                  ) : (
                    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                      {f.squad.map((p) => (
                        <div
                          key={p.playerId}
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
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
