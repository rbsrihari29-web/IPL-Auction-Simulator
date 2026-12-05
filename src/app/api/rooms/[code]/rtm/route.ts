import { NextResponse } from 'next/server';
import { submitRtmAction } from '@/lib/auction-service';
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
      decision?: 'YES' | 'NO';
      counterBidLakhs?: number | null;
    };

    const result = await submitRtmAction({
      roomCode: code,
      participantId: auth.participantId,
      decision: body.decision,
      counterBidLakhs: body.counterBidLakhs,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
