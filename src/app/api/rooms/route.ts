import { NextResponse } from 'next/server';
import { createRoom } from '@/lib/auction-service';
import { isHttpsRequest, setParticipantCookie } from '@/lib/auth';
import { checkRateLimit, handleApiError } from '@/lib/api-helpers';
import type { AuctionFormat } from '@/config/auction-rules';

export async function POST(request: Request) {
  try {
    const ip = request.headers.get('x-forwarded-for') ?? 'local';
    if (!checkRateLimit(`create:${ip}`, 15, 60_000)) {
      return NextResponse.json({ error: 'Too many requests. Please wait a moment.' }, { status: 429 });
    }

    const body = (await request.json()) as {
      displayName?: string;
      seasonYear?: number;
      format?: AuctionFormat;
      bidTimerSeconds?: 5 | 10 | 15;
    };

    const result = await createRoom({
      displayName: String(body.displayName ?? ''),
      seasonYear: Number(body.seasonYear),
      format: body.format as AuctionFormat,
      bidTimerSeconds: Number(body.bidTimerSeconds) as 5 | 10 | 15,
    });

    await setParticipantCookie(result.roomCode, result.rawToken, isHttpsRequest(request));
    return NextResponse.json({
      roomCode: result.roomCode,
      snapshot: result.snapshot,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
