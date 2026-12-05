import { NextResponse } from 'next/server';
import { AUCTION_RULE_PROFILES } from '@/config/auction-rules';
import { getFranchisesForYear } from '@/data/historical-franchises';
import { dbQuery } from '@/lib/db';
import { ensureHistoricalDataSeeded } from '@/lib/historical-seed';
import { handleApiError } from '@/lib/api-helpers';

export async function GET() {
  try {
    await ensureHistoricalDataSeeded();
    const seasonsRes = await dbQuery<{
      season_year: number;
      has_previous_season: boolean;
      pool_coverage_status: string;
      source_summary: string;
      notes: string | null;
    }>('SELECT * FROM historical_seasons ORDER BY season_year DESC');

    const countsRes = await dbQuery<{ season_year: number; cnt: string | number }>(
      'SELECT season_year, COUNT(*) AS cnt FROM historical_auction_pools GROUP BY season_year'
    );
    const countMap = new Map(countsRes.rows.map((r) => [r.season_year, Number(r.cnt)]));

    const seasons = seasonsRes.rows.map((s) => ({
      seasonYear: s.season_year,
      hasPreviousSeason: s.has_previous_season,
      poolCoverageStatus: s.pool_coverage_status,
      sourceSummary: s.source_summary,
      notes: s.notes,
      poolCount: countMap.get(s.season_year) ?? 0,
      franchises: getFranchisesForYear(s.season_year),
    }));

    return NextResponse.json({
      seasons,
      rules: AUCTION_RULE_PROFILES,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
