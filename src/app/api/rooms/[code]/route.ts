import { NextResponse } from 'next/server';
import { closeUnsavedRoom, getRoomSnapshot } from '@/lib/auction-service';
import { clearParticipantCookie, requireParticipant } from '@/lib/auth';
import { handleApiError } from '@/lib/api-helpers';

export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const { code } = await context.params;
    const auth = await requireParticipant(request, code);
    if (!auth) {
      return NextResponse.json(
        { error: 'Unauthorized: you are not a participant in this private room.' },
        { status: 401 }
      );
    }
    const snapshot = await getRoomSnapshot(code, auth.participantId);
    return NextResponse.json({ snapshot });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const { code } = await context.params;
    const auth = await requireParticipant(request, code);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const res = await closeUnsavedRoom({
      roomCode: code,
      participantId: auth.participantId,
    });
    await clearParticipantCookie(code);
    return NextResponse.json(res);
  } catch (err) {
    return handleApiError(err);
  }
}
