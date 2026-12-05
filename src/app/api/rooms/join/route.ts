import { NextResponse } from 'next/server';
import { joinRoom } from '@/lib/auction-service';
import { isHttpsRequest, setParticipantCookie } from '@/lib/auth';
import { checkRateLimit, handleApiError } from '@/lib/api-helpers';

export async function POST(request: Request) {
  try {
    const ip = request.headers.get('x-forwarded-for') ?? 'local';
    if (!checkRateLimit(`join:${ip}`, 25, 60_000)) {
      return NextResponse.json({ error: 'Too many join attempts. Please wait a moment.' }, { status: 429 });
    }

    const body = (await request.json()) as {
      roomCode?: string;
      displayName?: string;
    };

    const result = await joinRoom({
      roomCode: String(body.roomCode ?? ''),
      displayName: String(body.displayName ?? ''),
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
