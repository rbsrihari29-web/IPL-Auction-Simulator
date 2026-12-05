'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Gavel,
  History,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { AUCTION_RULE_PROFILES, type AuctionFormat } from '@/config/auction-rules';
import { getFranchisesForYear } from '@/data/historical-franchises';
import { Badge, Button, Card, Input, Select } from '@/components/ui/primitives';

const YEARS = Array.from({ length: 2026 - 2008 + 1 }, (_, i) => 2026 - i);

export default function HomePage() {
  const router = useRouter();
  const [mode, setMode] = useState<'create' | 'join'>('create');

  // Create form state
  const [createName, setCreateName] = useState('');
  const [seasonYear, setSeasonYear] = useState<number>(2025);
  const [format, setFormat] = useState<AuctionFormat>('MEGA');
  const [bidTimerSeconds, setBidTimerSeconds] = useState<5 | 10 | 15>(10);

  // Join form state
  const [joinCode, setJoinCode] = useState('');
  const [joinName, setJoinName] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const franchisesForSelectedYear = useMemo(
    () => getFranchisesForYear(seasonYear),
    [seasonYear]
  );

  const ruleProfile = AUCTION_RULE_PROFILES[format];

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: createName,
          seasonYear,
          format,
          bidTimerSeconds,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Failed to create room.');
        return;
      }
      router.push(`/room/${data.roomCode}`);
    } catch {
      setError('Network error while creating room.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJoinRoom(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomCode: joinCode.trim().toUpperCase(),
          displayName: joinName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Failed to join room.');
        return;
      }
      router.push(`/room/${data.roomCode}`);
    } catch {
      setError('Network error while joining room.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100">
      <header className="border-b border-slate-800/80 bg-[#0a101d]/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-400">
              <Gavel className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">
                Franchise Cricket Auction Simulator
              </h1>
              <p className="text-xs text-slate-400">
                Private Multiplayer Simulator (2008–2026) &middot; Unofficial Fan Project
              </p>
            </div>
          </div>

          <nav className="flex items-center gap-2">
            <Link
              href="/history"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800"
            >
              <History className="h-4 w-4 text-amber-400" />
              Auction History
            </Link>
            <Link
              href="/settings"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800"
            >
              <Settings className="h-4 w-4 text-sky-400" />
              Settings
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="grid gap-8 lg:grid-cols-12">
          {/* Left: Create or Join Private Room */}
          <div className="lg:col-span-7">
            <Card className="p-6">
              <div className="mb-6 flex gap-2 border-b border-slate-800 pb-4">
                <button
                  type="button"
                  onClick={() => {
                    setMode('create');
                    setError(null);
                  }}
                  className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${
                    mode === 'create'
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Create Room
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('join');
                    setError(null);
                  }}
                  className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${
                    mode === 'join'
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Join Room
                </button>
              </div>

              {error && (
                <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
                  {error}
                </div>
              )}

              {mode === 'create' ? (
                <form onSubmit={handleCreateRoom} className="space-y-5">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Your Name (Room Admin)
                    </label>
                    <Input
                      required
                      maxLength={24}
                      placeholder="Enter your display name"
                      value={createName}
                      onChange={(e) => setCreateName(e.target.value)}
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Auction Year
                      </label>
                      <Select
                        value={seasonYear}
                        onChange={(e) => setSeasonYear(Number(e.target.value))}
                      >
                        {YEARS.map((y) => (
                          <option key={y} value={y}>
                            {y} Season
                          </option>
                        ))}
                      </Select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Auction Format
                      </label>
                      <Select
                        value={format}
                        onChange={(e) => setFormat(e.target.value as AuctionFormat)}
                      >
                        <option value="MEGA">Mega Auction</option>
                        <option value="MINI">Mini Auction</option>
                      </Select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Bid Countdown
                      </label>
                      <Select
                        value={bidTimerSeconds}
                        onChange={(e) =>
                          setBidTimerSeconds(Number(e.target.value) as 5 | 10 | 15)
                        }
                      >
                        <option value={5}>5 seconds</option>
                        <option value={10}>10 seconds</option>
                        <option value={15}>15 seconds</option>
                      </Select>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-300">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="font-semibold text-white">
                        Active Rule Profile: {seasonYear} Pool + {ruleProfile.displayName} Rules
                      </span>
                      <Badge tone="amber">₹130 Cr Purse</Badge>
                    </div>
                    <p className="text-slate-400">
                      {format === 'MEGA'
                        ? 'Uses the historical franchises and auction pool of the selected year with verified Mega rules: up to 6 retentions/RTMs (max 5 capped, max 2 uncapped), Marquee set first, and 3-step RTM.'
                        : 'Uses the historical franchises and auction pool of the selected year with verified Mini rules: no RTM, no Mega marquee set, and contract-value retentions from the previous-season squad.'}
                    </p>
                  </div>

                  <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                    {submitting ? 'Creating Private Room...' : 'Create Private Auction Room'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </form>
              ) : (
                <form onSubmit={handleJoinRoom} className="space-y-5">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Invitation Room Code
                    </label>
                    <Input
                      required
                      maxLength={6}
                      placeholder="e.g. K7M9P2"
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      className="font-mono text-base uppercase tracking-widest"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Your Display Name
                    </label>
                    <Input
                      required
                      maxLength={24}
                      placeholder="Enter your name"
                      value={joinName}
                      onChange={(e) => setJoinName(e.target.value)}
                    />
                  </div>

                  <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                    {submitting ? 'Joining Room...' : 'Join Private Room'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </form>
              )}
            </Card>
          </div>

          {/* Right: Participating Historical Franchises Preview */}
          <div className="space-y-4 lg:col-span-5">
            <Card className="p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-amber-400" />
                  <h2 className="text-sm font-semibold text-white">
                    {seasonYear} Participating Franchises ({franchisesForSelectedYear.length})
                  </h2>
                </div>
                <Badge tone="sky">Historical Roster</Badge>
              </div>
              <p className="mb-4 text-xs text-slate-400">
                Unclaimed franchises are automatically managed by strategic computer opponents once
                the admin starts the auction.
              </p>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                {franchisesForSelectedYear.map((f) => (
                  <div
                    key={f.franchiseId}
                    className="flex items-center justify-between rounded-lg border border-slate-800/90 bg-slate-900/60 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: f.accentHex }}
                      />
                      <span className="text-sm font-medium text-slate-100">{f.displayName}</span>
                    </div>
                    <span className="font-mono text-xs text-slate-400">{f.shortCode}</span>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-5">
              <div className="mb-2 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-white">Room & Fairness Rules</h2>
              </div>
              <ul className="space-y-1.5 text-xs text-slate-400">
                <li>&bull; Private rooms only — reachable solely via 6-character invite code.</li>
                <li>&bull; Fixed ₹130 Cr purse, min 18 / max 25 squad, max 8 overseas players.</li>
                <li>&bull; Server-authoritative bids, countdowns, and atomic squad purchases.</li>
                <li>&bull; Unsaved rooms expire automatically; saved results archive to History.</li>
              </ul>
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
