'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Calendar, History, Shield } from 'lucide-react';
import { formatLakhs } from '@/lib/money';
import type { SavedHistoryRecord } from '@/types/auction';
import { Badge, Card } from '@/components/ui/primitives';

export default function HistoryListPage() {
  const [records, setRecords] = useState<SavedHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/history')
      .then((r) => r.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setRecords(data.records ?? []);
      })
      .catch(() => setError('Failed to load auction history.'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100">
      <header className="border-b border-slate-800 bg-[#0a101d]/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Home
            </Link>
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-amber-400" />
              <h1 className="text-lg font-bold text-white">Saved Auction History</h1>
            </div>
          </div>
          <Badge tone="neutral">View-Only Archive</Badge>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {loading ? (
          <Card className="p-8 text-center text-sm text-slate-400">
            Loading saved auctions...
          </Card>
        ) : error ? (
          <Card className="border-red-500/40 p-6 text-sm text-red-300">{error}</Card>
        ) : records.length === 0 ? (
          <Card className="p-10 text-center">
            <Shield className="mx-auto mb-3 h-8 w-8 text-slate-500" />
            <h2 className="text-base font-semibold text-white">No Saved Auctions Yet</h2>
            <p className="mt-1 text-sm text-slate-400">
              Only auctions explicitly saved by a room admin upon completion appear here.
            </p>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {records.map((rec) => (
              <Link key={rec.id} href={`/history/${rec.id}`}>
                <Card className="h-full p-5 transition hover:border-amber-500/50 hover:bg-[#10192d]">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Badge tone="amber">{rec.seasonYear}</Badge>
                      <Badge tone="sky">{rec.format} Auction</Badge>
                      <span className="font-mono text-xs text-slate-400">#{rec.roomCode}</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                      <Calendar className="h-3.5 w-3.5" />
                      {new Date(rec.savedAt).toLocaleDateString()}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-800/80 bg-slate-900/60 p-3 text-center">
                    <div>
                      <div className="text-[11px] uppercase text-slate-400">Sold</div>
                      <div className="font-mono text-base font-bold text-emerald-400">
                        {rec.summary.totalPlayersSold}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-slate-400">Unsold</div>
                      <div className="font-mono text-base font-bold text-slate-300">
                        {rec.summary.totalPlayersUnsold}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-slate-400">Total Spent</div>
                      <div className="font-mono text-base font-bold text-amber-300">
                        {formatLakhs(rec.summary.totalSpentLakhs)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-slate-300">
                    {rec.summary.participants.map((p, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5"
                      >
                        {p.displayName} ({p.shortCode})
                      </span>
                    ))}
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
