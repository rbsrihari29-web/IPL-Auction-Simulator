import { NextResponse } from 'next/server';
import { adminProceedToBidding, submitRetentions } from '@/lib/auction-service';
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
      action?: 'LOCK' | 'PROCEED_ALL';
      playerIds?: string[];
    };

    if (body.action === 'PROCEED_ALL') {
      const snapshot = await adminProceedToBidding({
        roomCode: code,
        participantId: auth.participantId,
      });
      return NextResponse.json({ snapshot });
    }

    const playerIds = Array.isArray(body.playerIds)
      ? body.playerIds.map((id) => String(id))
      : [];
    const snapshot = await submitRetentions({
      roomCode: code,
      participantId: auth.participantId,
      playerIds,
    });
    return NextResponse.json({ snapshot });
  } catch (err) {
    return handleApiError(err);
  }
}
