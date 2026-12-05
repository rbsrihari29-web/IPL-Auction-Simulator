'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, BookOpen, Database, Settings } from 'lucide-react';
import { formatLakhs } from '@/lib/money';
import type { AuctionRuleProfile } from '@/config/auction-rules';
import { Badge, Card } from '@/components/ui/primitives';

interface SeasonInfo {
  seasonYear: number;
  hasPreviousSeason: boolean;
  poolCoverageStatus: string;
  sourceSummary: string;
  notes: string | null;
  poolCount: number;
  franchises: Array<{ franchiseId: string; displayName: string; shortCode: string }>;
}

export default function SettingsPage() {
  const [seasons, setSeasons] = useState<SeasonInfo[]>([]);
  const [rules, setRules] = useState<Record<string, AuctionRuleProfile> | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/seasons')
      .then((r) => r.json())
      .then((data) => {
        setSeasons(data.seasons ?? []);
        setRules(data.rules ?? null);
      })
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
              <Settings className="h-5 w-5 text-sky-400" />
              <h1 className="text-lg font-bold text-white">Rules Engine &amp; Dataset Settings</h1>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {loading ? (
          <Card className="p-8 text-center text-sm text-slate-400">
            Loading rule profiles and dataset metadata...
          </Card>
        ) : (
          <>
            {/* Verified Rule Profiles */}
            {rules && (
              <div className="grid gap-5 md:grid-cols-2">
                {(['MEGA', 'MINI'] as const).map((key) => {
                  const profile = rules[key];
                  if (!profile) return null;
                  return (
                    <Card key={key} className="p-5">
                      <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <BookOpen className="h-4 w-4 text-amber-400" />
                          <h2 className="text-base font-bold text-white">
                            {profile.displayName} Rules
                          </h2>
                        </div>
                        <Badge tone="amber">Purse: {formatLakhs(profile.startingPurseLakhs)}</Badge>
                      </div>

                      <dl className="space-y-2 text-xs">
                        <div className="flex justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                          <dt className="text-slate-400">Effective Date</dt>
                          <dd className="text-right text-slate-200">{profile.effectiveDate}</dd>
                        </div>
                        <div className="flex justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                          <dt className="text-slate-400">Source</dt>
                          <dd className="text-right text-slate-200">{profile.sourceReference}</dd>
                        </div>
                        <div className="flex justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                          <dt className="text-slate-400">Squad Limits</dt>
                          <dd className="text-right text-slate-200">
                            Min {profile.squadLimits.minPlayers} / Max {profile.squadLimits.maxPlayers} (Max{' '}
                            {profile.squadLimits.maxOverseas} Overseas)
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                          <dt className="text-slate-400">RTM Availability</dt>
                          <dd className="text-right text-slate-200">
                            {profile.rtm.enabled
                              ? `Enabled (3-step counter-bid, ${profile.rtm.defaultDecisionTimerSeconds}s decision)`
                              : 'Disabled'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                          <dt className="text-slate-400">Marquee Set First</dt>
                          <dd className="text-right text-slate-200">
                            {profile.marqueeSetEnabled ? 'Yes' : 'No'}
                          </dd>
                        </div>
                        <div className="pt-1">
                          <dt className="mb-1 text-slate-400">Retention Framework</dt>
                          <dd className="rounded bg-slate-900/80 p-2.5 text-slate-300">
                            {profile.retention.usePreviousContractSalary
                              ? 'Retained players deduct their existing contract value (verified or documented estimate) from the ₹130 Cr purse. No Mega retention slabs.'
                              : `Up to ${profile.retention.maxTotalRetentionPlusRtm} total (max ${profile.retention.maxCapped} capped, max ${profile.retention.maxUncapped} uncapped). Capped slabs: ₹18, ₹14, ₹11, ₹18, ₹14 Cr. Uncapped: ₹4 Cr.`}
                          </dd>
                        </div>
                      </dl>
                    </Card>
                  );
                })}
              </div>
            )}

            {/* Bid Increment Slabs */}
            {rules?.MEGA && (
              <Card className="p-5">
                <h2 className="mb-3 text-sm font-bold text-white">
                  Standard Bid Increment Slabs
                </h2>
                <div className="grid gap-3 sm:grid-cols-4">
                  {rules.MEGA.bidIncrements.map((tier, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs"
                    >
                      <div className="text-slate-400">
                        {formatLakhs(tier.minLakhs)} &ndash;{' '}
                        {tier.maxLakhsExclusive ? formatLakhs(tier.maxLakhsExclusive) : 'Above'}
                      </div>
                      <div className="mt-1 font-mono text-sm font-bold text-amber-300">
                        +{formatLakhs(tier.incrementLakhs)}
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {/* Historical Dataset Coverage (2008-2026) */}
            <Card className="p-5">
              <div className="mb-4 flex items-center gap-2">
                <Database className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-white">
                  Historical Dataset Coverage (2008–2026)
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-4">Year</th>
                      <th className="py-2 pr-4">Franchises</th>
                      <th className="py-2 pr-4">Auction Pool</th>
                      <th className="py-2 pr-4">Coverage</th>
                      <th className="py-2">Sources &amp; Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {seasons.map((s) => (
                      <tr key={s.seasonYear}>
                        <td className="py-2.5 pr-4 font-mono font-semibold text-white">
                          {s.seasonYear}
                        </td>
                        <td className="py-2.5 pr-4 text-slate-300">
                          {s.franchises.map((f) => f.shortCode).join(', ')}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-amber-300">{s.poolCount}</td>
                        <td className="py-2.5 pr-4">
                          <Badge
                            tone={
                              s.poolCoverageStatus === 'complete'
                                ? 'emerald'
                                : s.poolCoverageStatus === 'partial_unsold'
                                  ? 'amber'
                                  : 'neutral'
                            }
                          >
                            {s.poolCoverageStatus}
                          </Badge>
                        </td>
                        <td className="py-2.5 text-slate-400">
                          {s.sourceSummary}
                          {s.notes ? ` — ${s.notes}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
