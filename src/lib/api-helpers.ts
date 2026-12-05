import { NextResponse } from 'next/server';
import { AuctionServiceError } from '@/lib/auction-service';

const rateWindows = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = rateWindows.get(key);
  if (!entry || now > entry.resetAt) {
    rateWindows.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function handleApiError(err: unknown) {
  if (err instanceof AuctionServiceError) {
    return NextResponse.json({ error: err.message }, { status: err.statusCode });
  }
  console.error('[API Error]', err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Internal server error' },
    { status: 500 }
  );
}
