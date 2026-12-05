import { NextResponse } from 'next/server';
import { skipLot } from '@/lib/auction-service';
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
    const body = (await request.json().catch(() => ({}))) as {
      expectedLotIndex?: number;
      expectedLotVersion?: number;
    };
    const result = await skipLot({
      roomCode: code,
      participantId: auth.participantId,
      expectedLotIndex:
        typeof body.expectedLotIndex === 'number' ? body.expectedLotIndex : undefined,
      expectedLotVersion:
        typeof body.expectedLotVersion === 'number' ? body.expectedLotVersion : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
