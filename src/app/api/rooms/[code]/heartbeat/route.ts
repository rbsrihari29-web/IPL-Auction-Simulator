import { NextResponse } from 'next/server';
import { cleanupExpiredRooms, recordHeartbeat } from '@/lib/auction-service';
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
    await recordHeartbeat(code, auth.participantId);
    await cleanupExpiredRooms();
    return NextResponse.json({ ok: true, serverNowMs: Date.now() });
  } catch (err) {
    return handleApiError(err);
  }
}
