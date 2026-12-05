import { NextResponse } from 'next/server';
import { listSavedAuctionHistory } from '@/lib/auction-service';
import { handleApiError } from '@/lib/api-helpers';

export async function GET() {
  try {
    const records = await listSavedAuctionHistory();
    return NextResponse.json({ records });
  } catch (err) {
    return handleApiError(err);
  }
}
