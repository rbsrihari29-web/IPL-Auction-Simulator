import { NextResponse } from 'next/server';
import { toggleReady } from '@/lib/auction-service';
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
    const body = (await request.json()) as { isReady?: boolean };
    const snapshot = await toggleReady({
      roomCode: code,
      participantId: auth.participantId,
      isReady: Boolean(body.isReady),
    });
    return NextResponse.json({ snapshot });
  } catch (err) {
    return handleApiError(err);
  }
}
