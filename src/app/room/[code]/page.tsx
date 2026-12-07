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
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);

  const clockOffsetRef = useRef<number>(0);
  const bestRttRef = useRef<number>(Infinity);
  const fetchInFlightRef = useRef<boolean>(false);
  const tickInFlightRef = useRef<boolean>(false);
  const lastTickAttemptAtRef = useRef<number>(0);
  const lastAiTriggeredVersionRef = useRef<number>(0);
  const humanActionInFlightRef = useRef<boolean>(false);
  const lastHumanActionAtRef = useRef<number>(0);
  const aiStepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiStepAbortRef = useRef<AbortController | null>(null);

  const handleHumanMutationStart = useCallback(() => {
    humanActionInFlightRef.current = true;
    lastHumanActionAtRef.current = Date.now();
    if (aiStepTimerRef.current) {
      clearTimeout(aiStepTimerRef.current);
      aiStepTimerRef.current = null;
    }
    if (aiStepAbortRef.current) {
      aiStepAbortRef.current.abort();
      aiStepAbortRef.current = null;
    }
  }, []);

  const handleHumanMutationEnd = useCallback(() => {
    humanActionInFlightRef.current = false;
    lastHumanActionAtRef.current = Date.now();
  }, []);

  useEffect(() => {
    params.then((p) => setRoomCode(p.code.toUpperCase()));
  }, [params]);

  const applySnapshot = useCallback(
    (next: RoomSnapshot, timing?: { reqStartMs: number; reqEndMs: number }) => {
      if (timing) {
        const rtt = Math.max(0, timing.reqEndMs - timing.reqStartMs);
        // serverNowMs is captured right at the end of DB work before response returns,
        // so it aligns closely with reqEndMs minus the short one-way response transit time.
        const estimatedOneWayReturn = Math.min(rtt / 4, 150);
        const sampleOffset = next.serverNowMs - (timing.reqEndMs - estimatedOneWayReturn);
        if (bestRttRef.current === Infinity || rtt <= bestRttRef.current + 150) {
          bestRttRef.current = Math.min(bestRttRef.current, rtt);
          clockOffsetRef.current = sampleOffset;
          setClockOffsetMs(sampleOffset);
        }
      } else if (bestRttRef.current === Infinity) {
        const fallbackOffset = next.serverNowMs - Date.now();
        clockOffsetRef.current = fallbackOffset;
        setClockOffsetMs(fallbackOffset);
      }

      setSnapshot((prev) => {
        if (prev && prev.room.id === next.room.id && next.room.lotVersion < prev.room.lotVersion) {
          return prev;
        }
        return next;
      });
    },
    []
  );

  const fetchLatestSnapshot = useCallback(async () => {
    if (!roomCode || fetchInFlightRef.current) return;
    fetchInFlightRef.current = true;
    const reqStartMs = Date.now();
    try {
      const res = await fetch(`/api/rooms/${roomCode}`, { cache: 'no-store' });
      const reqEndMs = Date.now();
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Unable to load room.');
        setConnectionState('reconnecting');
      } else {
        setError(null);
        setConnectionState('connected');
        applySnapshot(data.snapshot, { reqStartMs, reqEndMs });
      }
    } catch {
      setConnectionState('reconnecting');
    } finally {
      fetchInFlightRef.current = false;
      setLoading(false);
    }
  }, [roomCode, applySnapshot]);

  // Initial load
  useEffect(() => {
    if (roomCode) {
      void fetchLatestSnapshot();
    }
  }, [roomCode, fetchLatestSnapshot]);

  // Real-time transport: Supabase Realtime (if configured) + SSE / fast poll fallback
  useEffect(() => {
    if (!roomCode) return;

    let cleanupSupabase: (() => void) | undefined;
    let supabaseConfigured = false;
    let supabaseSubscribed = false;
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
            .subscribe((status) => {
              supabaseSubscribed = status === 'SUBSCRIBED';
            });
          cleanupSupabase = () => {
            void client.removeChannel(channel);
          };
          supabaseConfigured = true;
        } else {
          console.warn('Ignoring invalid NEXT_PUBLIC_SUPABASE_URL protocol:', parsed.protocol);
        }
      } catch (err) {
        console.warn('Supabase Realtime disabled due to invalid client URL:', err);
      }
    }

    // Only keep an EventSource SSE stream open when Supabase Realtime isn't configured
    let es: EventSource | null = null;
    if (!supabaseConfigured) {
      es = new EventSource(`/api/rooms/${roomCode}/events`);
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
      // Do not flash 'reconnecting' on normal serverless SSE recycles; fetchLatestSnapshot owns connectionState
    }

    // Periodic heartbeat + fast reconciliation so updates stay responsive across serverless instances
    let tickCount = 0;
    const hb = setInterval(() => {
      tickCount++;
      if (!supabaseSubscribed || tickCount % 2 === 0) {
        void fetchLatestSnapshot();
      }
      if (tickCount % 5 === 0) {
        void fetch(`/api/rooms/${roomCode}/heartbeat`, { method: 'POST' }).catch(() => {});
      }
    }, 1_500);

    return () => {
      es?.close();
      cleanupSupabase?.();
      clearInterval(hb);
    };
  }, [roomCode, fetchLatestSnapshot]);

  const roomStatus = snapshot?.room.status;
  const roomIsPaused = snapshot?.room.isPaused;
  const roomPhase = snapshot?.room.auctionPhase;
  const roomLotVersion = snapshot?.room.lotVersion;
  const roomExpiresAtMs = snapshot?.room.phaseExpiresAtMs;
  const roomBidTimerSec = snapshot?.room.bidTimerSeconds ?? 10;

  // Idempotent server-authoritative expiry check (does NOT trigger React re-renders every tick)
  useEffect(() => {
    if (roomStatus !== 'ACTIVE' || roomIsPaused || !roomExpiresAtMs) return;

    const checkExpiry = () => {
      if (humanActionInFlightRef.current) return;
      const serverNow = Date.now() + clockOffsetRef.current;
      const diff = roomExpiresAtMs - serverNow;
      const nowLocal = Date.now();

      if (
        diff <= -120 &&
        !tickInFlightRef.current &&
        nowLocal - lastTickAttemptAtRef.current >= 900
      ) {
        tickInFlightRef.current = true;
        lastTickAttemptAtRef.current = nowLocal;
        const reqStartMs = nowLocal;
        fetch(`/api/rooms/${roomCode}/tick`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedLotVersion: roomLotVersion,
            expectedPhase: roomPhase,
          }),
        })
          .then((r) => r.json().then((data) => ({ ok: r.ok, data })))
          .then(({ ok, data }) => {
            if (ok && data.snapshot) {
              applySnapshot(data.snapshot, { reqStartMs, reqEndMs: Date.now() });
            }
            if (data.message) setStatusBanner(data.message);
          })
          .catch(() => {})
          .finally(() => {
            tickInFlightRef.current = false;
          });
      }
    };

    checkExpiry();
    const id = setInterval(checkExpiry, 250);
    return () => clearInterval(id);
  }, [roomStatus, roomIsPaused, roomExpiresAtMs, roomLotVersion, roomPhase, roomCode, applySnapshot]);

  // Elect one connected client (Admin if online, else first connected participant) to drive AI steps
  const aiDriverId = snapshot
    ? snapshot.participants.find((p) => p.isAdmin && p.isConnected)?.id ??
      snapshot.participants.find((p) => p.isConnected)?.id ??
      snapshot.me.participantId
    : null;
  const isAiDriver = Boolean(snapshot && aiDriverId === snapshot.me.participantId);

  // Trigger server-authoritative AI step cleanly during active bidding
  useEffect(() => {
    if (
      !isAiDriver ||
      roomStatus !== 'ACTIVE' ||
      roomIsPaused ||
      roomPhase !== 'BIDDING' ||
      roomLotVersion === undefined
    ) {
      return;
    }
    if (lastAiTriggeredVersionRef.current === roomLotVersion) return;

    const targetVersion = roomLotVersion;
    const baseDelayMs = roomBidTimerSec <= 5 ? 750 : 1050;
    const msSinceHumanAction = Date.now() - lastHumanActionAtRef.current;
    const delayMs = Math.max(baseDelayMs, msSinceHumanAction < 1200 ? 1200 - msSinceHumanAction : 0);

    if (aiStepTimerRef.current) {
      clearTimeout(aiStepTimerRef.current);
    }
    const timer = setTimeout(() => {
      aiStepTimerRef.current = null;
      if (humanActionInFlightRef.current) return;
      if (lastAiTriggeredVersionRef.current === targetVersion) return;
      lastAiTriggeredVersionRef.current = targetVersion;

      const controller = new AbortController();
      aiStepAbortRef.current = controller;
      const reqStartMs = Date.now();

      fetch(`/api/rooms/${roomCode}/ai-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLotVersion: targetVersion }),
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((data) => {
          if (!humanActionInFlightRef.current && data.acted && data.snapshot) {
            applySnapshot(data.snapshot, { reqStartMs, reqEndMs: Date.now() });
            if (data.message) setStatusBanner(data.message);
          }
        })
        .catch(() => {
          // Allow retry if network call failed or was aborted for a human bid
          if (lastAiTriggeredVersionRef.current === targetVersion) {
            lastAiTriggeredVersionRef.current = 0;
          }
        })
        .finally(() => {
          if (aiStepAbortRef.current === controller) {
            aiStepAbortRef.current = null;
          }
        });
    }, delayMs);
    aiStepTimerRef.current = timer;

    return () => {
      clearTimeout(timer);
      if (aiStepTimerRef.current === timer) {
        aiStepTimerRef.current = null;
      }
    };
  }, [
    isAiDriver,
    roomStatus,
    roomIsPaused,
    roomPhase,
    roomLotVersion,
    roomBidTimerSec,
    roomCode,
    applySnapshot,
  ]);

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
      clockOffsetMs={clockOffsetMs}
      statusBanner={statusBanner}
      connectionState={connectionState}
      onSnapshot={applySnapshot}
      onBanner={setStatusBanner}
      onMutationStart={handleHumanMutationStart}
      onMutationEnd={handleHumanMutationEnd}
    />
  );
}
