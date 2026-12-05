import { NextResponse } from 'next/server';
import { adminControlAction } from '@/lib/auction-service';
import { requireParticipant } from '@/lib/auth';
import { handleApiError } from '@/lib/api-helpers';

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const { code } = await context.params;
    const auth = await requireParticipant(request, code);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const body = (await request.json()) as {
      action: 'PAUSE' | 'RESUME' | 'SET_TIMER' | 'END_EARLY';
      bidTimerSeconds?: 5 | 10 | 15;
    };

    const result = await adminControlAction({
      roomCode: code,
      participantId: auth.participantId,
      action: body.action,
      bidTimerSeconds: body.bidTimerSeconds,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
