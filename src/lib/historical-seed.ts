import fs from 'node:fs';
import path from 'node:path';
import { AUCTION_RULE_PROFILES } from '@/config/auction-rules';
import { CANONICAL_FRANCHISES, getFranchisesForYear } from '@/data/historical-franchises';
import { dbQuery, runInTransaction } from '@/lib/db';

export interface HistoricalPlayerSeed {
  id: string;
  fullName: string;
  nationality: string;
  isOverseas: boolean;
  primaryRole: 'Batter' | 'Bowler' | 'All-Rounder' | 'Wicketkeeper';
}

export interface HistoricalPoolSeed {
  id: string;
  seasonYear: number;
  playerId: string;
  basePriceLakhs: number;
  isCapped: boolean;
  isMarquee: boolean;
  auctionSet: string | null;
  auctionOrder: number;
  previousFranchiseId: string | null;
  historicalOutcome: 'sold' | 'unsold' | 'withdrawn' | 'unknown';
  historicalSoldPriceLakhs: number | null;
  dataSource: string;
  verificationStatus: 'verified' | 'recovered' | 'estimated';
}

export interface PreviousSquadSeed {
  id: string;
  auctionYear: number;
  sourceSeasonYear: number;
  franchiseId: string;
  playerId: string;
  isCapped: boolean;
  contractSalaryLakhs: number;
  salaryStatus: 'verified' | 'reported' | 'estimated';
  dataSource: string;
}

export interface HistoricalSeasonSeed {
  seasonYear: number;
  hasPreviousSeason: boolean;
  poolCoverageStatus: 'complete' | 'partial_unsold' | 'sold_only';
  sourceSummary: string;
  notes: string | null;
}

export interface HistoricalDatasetFile {
  generatedAt: string;
  seasons: HistoricalSeasonSeed[];
  players: HistoricalPlayerSeed[];
  auctionPools: HistoricalPoolSeed[];
  previousSeasonSquads: PreviousSquadSeed[];
}

const globalSeedState = globalThis as unknown as {
  __iplSeedPromise?: Promise<void>;
  __iplDatasetCache?: HistoricalDatasetFile;
};

export function loadHistoricalDatasetFromDisk(): HistoricalDatasetFile {
  if (globalSeedState.__iplDatasetCache) {
    return globalSeedState.__iplDatasetCache;
  }
  const datasetPath = path.resolve(
    process.cwd(),
    'src',
    'data',
    'generated',
    'historical-ipl-dataset.json'
  );
  if (!fs.existsSync(datasetPath)) {
    throw new Error(
      `Historical dataset file missing at ${datasetPath}. Run scripts/build_historical_data.py first.`
    );
  }
  const raw = fs.readFileSync(datasetPath, 'utf-8');
  const parsed = JSON.parse(raw) as HistoricalDatasetFile;
  globalSeedState.__iplDatasetCache = parsed;
  return parsed;
}

export function resetSeedCache(): void {
  globalSeedState.__iplSeedPromise = undefined;
}

export async function ensureHistoricalDataSeeded(): Promise<void> {
  if (!globalSeedState.__iplSeedPromise) {
    globalSeedState.__iplSeedPromise = (async () => {
      const dataset = loadHistoricalDatasetFromDisk();

      const countsRes = await dbQuery<{
        seasons_cnt: string | number;
        prev_cnt: string | number;
        pool_cnt: string | number;
        players_cnt: string | number;
        rules_cnt: string | number;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM historical_seasons) AS seasons_cnt,
           (SELECT COUNT(*) FROM previous_season_squads) AS prev_cnt,
           (SELECT COUNT(*) FROM historical_auction_pools) AS pool_cnt,
           (SELECT COUNT(*) FROM historical_players) AS players_cnt,
           (SELECT COUNT(*) FROM auction_rule_configs) AS rules_cnt`
      );
      const counts = countsRes.rows[0];

      if (
        Number(counts?.seasons_cnt ?? 0) >= 19 &&
        Number(counts?.rules_cnt ?? 0) >= 2 &&
        Number(counts?.prev_cnt ?? 0) === dataset.previousSeasonSquads.length &&
        Number(counts?.pool_cnt ?? 0) === dataset.auctionPools.length &&
        Number(counts?.players_cnt ?? 0) === dataset.players.length
      ) {
        return;
      }

      await runInTransaction(async (client) => {
        // Refresh previous_season_squads cleanly (no FKs point to it)
        await client.query('DELETE FROM previous_season_squads');
        // 1. Canonical Franchises
        for (const f of CANONICAL_FRANCHISES) {
          await client.query(
            `INSERT INTO historical_franchises (id, canonical_name, short_code, accent_hex, founded_year, defunct_year)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE SET
               canonical_name = EXCLUDED.canonical_name,
               short_code = EXCLUDED.short_code,
               accent_hex = EXCLUDED.accent_hex`,
            [f.id, f.canonicalName, f.shortCode, f.accentHex, f.foundedYear, f.defunctYear]
          );
        }

        // 2. Historical Seasons & Year-specific Franchise Names
        for (const s of dataset.seasons) {
          await client.query(
            `INSERT INTO historical_seasons (season_year, has_previous_season, pool_coverage_status, source_summary, notes)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (season_year) DO UPDATE SET
               pool_coverage_status = EXCLUDED.pool_coverage_status,
               source_summary = EXCLUDED.source_summary,
               notes = EXCLUDED.notes`,
            [s.seasonYear, s.hasPreviousSeason, s.poolCoverageStatus, s.sourceSummary, s.notes]
          );

          for (const sf of getFranchisesForYear(s.seasonYear)) {
            await client.query(
              `INSERT INTO historical_season_franchises (season_year, franchise_id, display_name, short_code)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (season_year, franchise_id) DO UPDATE SET
                 display_name = EXCLUDED.display_name,
                 short_code = EXCLUDED.short_code`,
              [sf.seasonYear, sf.franchiseId, sf.displayName, sf.shortCode]
            );
          }
        }

        // 3. Rule Configurations
        for (const profile of Object.values(AUCTION_RULE_PROFILES)) {
          await client.query(
            `INSERT INTO auction_rule_configs (format, effective_date, source_reference, config_json)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (format) DO UPDATE SET
               effective_date = EXCLUDED.effective_date,
               source_reference = EXCLUDED.source_reference,
               config_json = EXCLUDED.config_json`,
            [profile.format, profile.effectiveDate, profile.sourceReference, JSON.stringify(profile)]
          );
        }

        // 4. Master Players (chunked batch inserts for speed)
        const batchSize = 250;
        for (let i = 0; i < dataset.players.length; i += batchSize) {
          const chunk = dataset.players.slice(i, i + batchSize);
          const values: unknown[] = [];
          const placeholders: string[] = [];
          chunk.forEach((p, idx) => {
            const base = idx * 5;
            placeholders.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`
            );
            values.push(p.id, p.fullName, p.nationality, p.isOverseas, p.primaryRole);
          });
          await client.query(
            `INSERT INTO historical_players (id, full_name, nationality, is_overseas, primary_role)
             VALUES ${placeholders.join(',')}
             ON CONFLICT (id) DO UPDATE SET
               full_name = EXCLUDED.full_name,
               nationality = EXCLUDED.nationality,
               is_overseas = EXCLUDED.is_overseas,
               primary_role = EXCLUDED.primary_role`,
            values
          );
        }

        // 5. Auction Pools
        for (let i = 0; i < dataset.auctionPools.length; i += batchSize) {
          const chunk = dataset.auctionPools.slice(i, i + batchSize);
          const values: unknown[] = [];
          const placeholders: string[] = [];
          chunk.forEach((p, idx) => {
            const base = idx * 12;
            placeholders.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12})`
            );
            values.push(
              p.id,
              p.seasonYear,
              p.playerId,
              p.basePriceLakhs,
              p.isCapped,
              p.isMarquee,
              p.auctionSet,
              p.auctionOrder,
              p.previousFranchiseId,
              p.historicalOutcome,
              p.historicalSoldPriceLakhs,
              p.dataSource
            );
          });
          // Note: include verification_status in separate insert if needed -> let's include all 13 columns!
          values.length = 0;
          placeholders.length = 0;
          chunk.forEach((p, idx) => {
            const base = idx * 13;
            placeholders.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13})`
            );
            values.push(
              p.id,
              p.seasonYear,
              p.playerId,
              p.basePriceLakhs,
              p.isCapped,
              p.isMarquee,
              p.auctionSet,
              p.auctionOrder,
              p.previousFranchiseId,
              p.historicalOutcome,
              p.historicalSoldPriceLakhs,
              p.dataSource,
              p.verificationStatus
            );
          });
          await client.query(
            `INSERT INTO historical_auction_pools
             (id, season_year, player_id, base_price_lakhs, is_capped, is_marquee, auction_set, auction_order, previous_franchise_id, historical_outcome, historical_sold_price_lakhs, data_source, verification_status)
             VALUES ${placeholders.join(',')}
             ON CONFLICT (season_year, player_id) DO UPDATE SET
               base_price_lakhs = EXCLUDED.base_price_lakhs,
               is_capped = EXCLUDED.is_capped,
               is_marquee = EXCLUDED.is_marquee,
               auction_set = EXCLUDED.auction_set,
               auction_order = EXCLUDED.auction_order,
               previous_franchise_id = EXCLUDED.previous_franchise_id,
               historical_outcome = EXCLUDED.historical_outcome,
               historical_sold_price_lakhs = EXCLUDED.historical_sold_price_lakhs,
               data_source = EXCLUDED.data_source,
               verification_status = EXCLUDED.verification_status`,
            values
          );
        }

        // Purge obsolete duplicate pool entries (e.g. merged aliases) not referenced by any active room
        await client.query(
          `DELETE FROM historical_auction_pools
           WHERE id != ALL($1::text[])
             AND NOT EXISTS (
               SELECT 1 FROM room_players rp WHERE rp.pool_entry_id = historical_auction_pools.id
             )`,
          [dataset.auctionPools.map((p) => p.id)]
        );

        // 6. Previous Season Squads
        for (let i = 0; i < dataset.previousSeasonSquads.length; i += batchSize) {
          const chunk = dataset.previousSeasonSquads.slice(i, i + batchSize);
          const values: unknown[] = [];
          const placeholders: string[] = [];
          chunk.forEach((s, idx) => {
            const base = idx * 9;
            placeholders.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`
            );
            values.push(
              s.id,
              s.auctionYear,
              s.sourceSeasonYear,
              s.franchiseId,
              s.playerId,
              s.isCapped,
              s.contractSalaryLakhs,
              s.salaryStatus,
              s.dataSource
            );
          });
          await client.query(
            `INSERT INTO previous_season_squads
             (id, auction_year, source_season_year, franchise_id, player_id, is_capped, contract_salary_lakhs, salary_status, data_source)
             VALUES ${placeholders.join(',')}
             ON CONFLICT (auction_year, franchise_id, player_id) DO NOTHING`,
            values
          );
        }
      });
    })().catch((err) => {
      globalSeedState.__iplSeedPromise = undefined;
      throw err;
    });
  }
  return globalSeedState.__iplSeedPromise;
}
