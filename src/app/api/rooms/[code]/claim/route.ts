import { NextResponse } from 'next/server';
import { claimFranchise } from '@/lib/auction-service';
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
    const body = (await request.json()) as { teamId?: string };
    const snapshot = await claimFranchise({
      roomCode: code,
      participantId: auth.participantId,
      teamId: String(body.teamId ?? ''),
    });
    return NextResponse.json({ snapshot });
  } catch (err) {
    return handleApiError(err);
  }
}
