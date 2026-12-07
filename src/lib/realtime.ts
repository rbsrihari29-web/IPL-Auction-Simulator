import { after } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type Listener = (payload: string) => void;

const globalForBus = globalThis as unknown as {
  __iplRoomListeners?: Map<string, Set<Listener>>;
  __supabaseAdmin?: SupabaseClient;
};

function getListenersMap(): Map<string, Set<Listener>> {
  if (!globalForBus.__iplRoomListeners) {
    globalForBus.__iplRoomListeners = new Map();
  }
  return globalForBus.__iplRoomListeners;
}

function cleanEnv(val: string | undefined): string | undefined {
  const trimmed = val?.trim().replace(/^["'](.*)["']$/, '$1').trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function getSupabaseUrl(): string | undefined {
  const raw = cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_URL) || cleanEnv(process.env.SUPABASE_URL);
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function isSupabaseRealtimeEnabled(): boolean {
  return Boolean(
    getSupabaseUrl() &&
      (cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) || cleanEnv(process.env.SUPABASE_ANON_KEY)) &&
      cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
}

function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseRealtimeEnabled()) return null;
  if (!globalForBus.__supabaseAdmin) {
    const url = getSupabaseUrl();
    const key = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
    if (!url || !key) return null;
    globalForBus.__supabaseAdmin = createClient(url, key, {
      auth: { persistSession: false },
    });
  }
  return globalForBus.__supabaseAdmin;
}

export function subscribeRoomEvents(roomCode: string, listener: Listener): () => void {
  const code = roomCode.toUpperCase();
  const map = getListenersMap();
  let set = map.get(code);
  if (!set) {
    set = new Set();
    map.set(code, set);
  }
  set.add(listener);
  return () => {
    const existing = map.get(code);
    if (existing) {
      existing.delete(listener);
      if (existing.size === 0) map.delete(code);
    }
  };
}

export async function broadcastRoomUpdate(
  roomCode: string,
  event: { type: string; lotVersion?: number; message?: string; deleted?: boolean }
): Promise<void> {
  const code = roomCode.toUpperCase();
  const payload = JSON.stringify({ ...event, serverNowMs: Date.now() });

  // Local SSE listeners
  const set = getListenersMap().get(code);
  if (set) {
    for (const listener of set) {
      try {
        listener(payload);
      } catch {
        // Ignore disconnected stream errors
      }
    }
  }

  // Production Supabase Realtime Broadcast — schedule via Next.js after() so mutations return immediately
  const supabase = getSupabaseAdmin();
  if (supabase) {
    const sendBroadcast = async () => {
      try {
        const channel = supabase.channel(`room:${code}`);
        await channel.send({
          type: 'broadcast',
          event: 'room_update',
          payload: { ...event, serverNowMs: Date.now() },
        });
        await supabase.removeChannel(channel);
      } catch {
        // Clients also reconcile via periodic heartbeat/snapshot fetch
      }
    };
    try {
      after(sendBroadcast);
    } catch {
      void sendBroadcast();
    }
  }
}
