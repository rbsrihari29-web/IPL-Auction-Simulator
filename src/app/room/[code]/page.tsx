'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createClient } from '@supabase/supabase-js';
import { AuctionRoomView } from '@/components/room/AuctionRoomView';
import { LobbyView } from '@/components/room/LobbyView';
import { ResultsView } from '@/components/room/ResultsView';
import { RetentionView } from '@/components/room/RetentionView';
import { Card } from '@/components/ui/primitives';
import type { RoomSnapshot } from '@/types/auction';

export default function RoomPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const [roomCode, setRoomCode] = useState<string>('');
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<'connected' | 'reconnecting'>('connected');
  const [remainingMs, setRemainingMs] = useState<number>(0);

  const clockOffsetRef = useRef<number>(0);
  const tickInFlightRef = useRef<boolean>(false);
  const lastAiTriggeredVersionRef = useRef<number>(0);

  useEffect(() => {
    params.then((p) => setRoomCode(p.code.toUpperCase()));
  }, [params]);

  const applySnapshot = useCallback((next: RoomSnapshot) => {
    clockOffsetRef.current = next.serverNowMs - Date.now();
    setSnapshot(next);
  }, []);

  const fetchLatestSnapshot = useCallback(async () => {
    if (!roomCode) return;
    try {
      const res = await fetch(`/api/rooms/${roomCode}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Unable to load room.');
        setConnectionState('reconnecting');
      } else {
        setError(null);
        setConnectionState('connected');
        applySnapshot(data.snapshot);
      }
    } catch {
      setConnectionState('reconnecting');
    } finally {
      setLoading(false);
    }
  }, [roomCode, applySnapshot]);

  // Initial load
  useEffect(() => {
    if (roomCode) {
      void fetchLatestSnapshot();
    }
  }, [roomCode, fetchLatestSnapshot]);

  // Real-time transport: Supabase Realtime (if configured) + SSE fallback
  useEffect(() => {
    if (!roomCode) return;

    const es = new EventSource(`/api/rooms/${roomCode}/events`);
    es.onopen = () => setConnectionState('connected');
    es.onmessage = (evt) => {
      try {
        const payload = JSON.parse(evt.data) as {
          type?: string;
          message?: string;
          deleted?: boolean;
        };
        if (payload.deleted) {
          setError('This room was closed by the admin.');
          return;
        }
        if (payload.message) {
          setStatusBanner(payload.message);
        }
        if (payload.type && payload.type !== 'CONNECTED') {
          void fetchLatestSnapshot();
        }
      } catch {
        // Ignore malformed pings
      }
    };
    es.onerror = () => {
      setConnectionState('reconnecting');
    };

    // Optional Supabase Realtime subscription in production
    let cleanupSupabase: (() => void) | undefined;
    let supabaseActive = false;
    const rawSbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/^["'](.*)["']$/, '$1').trim();
    const rawSbKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim().replace(/^["'](.*)["']$/, '$1').trim();
    if (rawSbUrl && rawSbKey) {
      try {
        const parsed = new URL(rawSbUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const client = createClient(parsed.toString().replace(/\/$/, ''), rawSbKey);
          const channel = client.channel(`room:${roomCode}`);
          channel
            .on('broadcast', { event: 'room_update' }, (msg) => {
              const payload = msg.payload as { message?: string; deleted?: boolean };
              if (payload?.deleted) {
                setError('This room was closed by the admin.');
                return;
              }
              if (payload?.message) setStatusBanner(payload.message);
              void fetchLatestSnapshot();
            })
            .subscribe();
          cleanupSupabase = () => {
            void client.removeChannel(channel);
          };
          supabaseActive = true;
        } else {
          console.warn('Ignoring invalid NEXT_PUBLIC_SUPABASE_URL protocol:', parsed.protocol);
        }
      } catch (err) {
        console.warn('Supabase Realtime disabled due to invalid client URL:', err);
      }
    }

    // Periodic heartbeat + state reconciliation (handles disconnects & Vercel SSE limits cleanly)
    const pollIntervalMs = supabaseActive ? 10_000 : 2_000;
    let tickCount = 0;
    const hb = setInterval(() => {
      tickCount++;
      if (supabaseActive || tickCount % 5 === 0) {
        void fetch(`/api/rooms/${roomCode}/heartbeat`, { method: 'POST' }).catch(() => {});
      }
      void fetchLatestSnapshot();
    }, pollIntervalMs);

    return () => {
      es.close();
      cleanupSupabase?.();
      clearInterval(hb);
    };
  }, [roomCode, fetchLatestSnapshot]);

  const roomStatus = snapshot?.room.status;
  const roomIsPaused = snapshot?.room.isPaused;
  const roomPhase = snapshot?.room.auctionPhase;
  const roomLotVersion = snapshot?.room.lotVersion;
  const roomExpiresAtMs = snapshot?.room.phaseExpiresAtMs;
  const roomRemainingPauseMs = snapshot?.room.remainingMsOnPause;

  // Synchronized countdown + idempotent expiry tick
  useEffect(() => {
    if (roomStatus !== 'ACTIVE') return;

    const updateTimer = () => {
      if (roomIsPaused) {
        setRemainingMs(roomRemainingPauseMs ?? 0);
        return;
      }
      if (!roomExpiresAtMs) {
        setRemainingMs(0);
        return;
      }
      const serverNow = Date.now() + clockOffsetRef.current;
      const diff = Math.max(0, roomExpiresAtMs - serverNow);
      setRemainingMs(diff);

      if (diff <= 0 && !tickInFlightRef.current) {
        tickInFlightRef.current = true;
        fetch(`/api/rooms/${roomCode}/tick`, { method: 'POST' })
          .then((r) => r.json())
          .then((data) => {
            if (data.snapshot) applySnapshot(data.snapshot);
            if (data.message) setStatusBanner(data.message);
          })
          .catch(() => {})
          .finally(() => {
            tickInFlightRef.current = false;
          });
      }
    };

    updateTimer();
    const id = setInterval(updateTimer, 150);
    return () => clearInterval(id);
  }, [
    roomStatus,
    roomIsPaused,
    roomExpiresAtMs,
    roomRemainingPauseMs,
    roomCode,
    applySnapshot,
  ]);

  // Trigger server-authoritative AI step cleanly during active bidding
  useEffect(() => {
    if (
      roomStatus !== 'ACTIVE' ||
      roomIsPaused ||
      roomPhase !== 'BIDDING' ||
      roomLotVersion === undefined
    ) {
      return;
    }
    if (lastAiTriggeredVersionRef.current === roomLotVersion) return;

    const targetVersion = roomLotVersion;
    const timer = setTimeout(() => {
      if (lastAiTriggeredVersionRef.current === targetVersion) return;
      lastAiTriggeredVersionRef.current = targetVersion;

      fetch(`/api/rooms/${roomCode}/ai-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLotVersion: targetVersion }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.acted && data.snapshot) {
            applySnapshot(data.snapshot);
            if (data.message) setStatusBanner(data.message);
          }
        })
        .catch(() => {
          // Allow retry if network call failed
          if (lastAiTriggeredVersionRef.current === targetVersion) {
            lastAiTriggeredVersionRef.current = 0;
          }
        });
    }, 550);

    return () => clearTimeout(timer);
  }, [roomStatus, roomIsPaused, roomPhase, roomLotVersion, roomCode, applySnapshot]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#070b14] text-sm text-slate-400">
        Connecting to auction room...
      </div>
    );
  }

  if (error || !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#070b14] p-4">
        <Card className="max-w-md p-6 text-center">
          <h1 className="text-lg font-bold text-white">Room Unavailable</h1>
          <p className="mt-2 text-sm text-red-300">
            {error ?? 'You do not have access to this private room.'}
          </p>
          <Link
            href="/"
            className="mt-5 inline-block rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
          >
            Return Home
          </Link>
        </Card>
      </div>
    );
  }

  if (snapshot.room.status === 'LOBBY') {
    return <LobbyView snapshot={snapshot} onSnapshot={applySnapshot} />;
  }

  if (snapshot.room.status === 'RETENTION') {
    return <RetentionView snapshot={snapshot} onSnapshot={applySnapshot} />;
  }

  if (snapshot.room.status === 'COMPLETED') {
    return <ResultsView snapshot={snapshot} onSnapshot={applySnapshot} />;
  }

  return (
    <AuctionRoomView
      snapshot={snapshot}
      remainingMs={remainingMs}
      statusBanner={statusBanner}
      connectionState={connectionState}
      onSnapshot={applySnapshot}
      onBanner={setStatusBanner}
    />
  );
}
