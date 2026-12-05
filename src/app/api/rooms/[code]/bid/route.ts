import { NextResponse } from 'next/server';
import { placeBid } from '@/lib/auction-service';
import { requireParticipant } from '@/lib/auth';
import { checkRateLimit, handleApiError } from '@/lib/api-helpers';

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
    if (!checkRateLimit(`bid:${auth.participantId}`, 25, 5_000)) {
      return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
    }

    const body = (await request.json()) as {
      idempotencyKey?: string;
      expectedLotVersion?: number;
      expectedPoolEntryId?: string;
      expectedCurrentBidLakhs?: number | null;
    };

    const result = await placeBid({
      roomCode: code,
      participantId: auth.participantId,
      idempotencyKey: body.idempotencyKey,
      expectedLotVersion:
        typeof body.expectedLotVersion === 'number' ? body.expectedLotVersion : undefined,
      expectedPoolEntryId:
        typeof body.expectedPoolEntryId === 'string' ? body.expectedPoolEntryId : undefined,
      expectedCurrentBidLakhs:
        body.expectedCurrentBidLakhs === null || typeof body.expectedCurrentBidLakhs === 'number'
          ? body.expectedCurrentBidLakhs
          : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
