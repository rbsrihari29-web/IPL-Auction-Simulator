import { NextResponse } from 'next/server';
import { getSavedHistoryById } from '@/lib/auction-service';
import { handleApiError } from '@/lib/api-helpers';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const record = await getSavedHistoryById(id);
    if (!record) {
      return NextResponse.json({ error: 'Saved auction record not found.' }, { status: 404 });
    }
    return NextResponse.json({ record });
  } catch (err) {
    return handleApiError(err);
  }
}
