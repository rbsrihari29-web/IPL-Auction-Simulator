import { getFranchisesForYear } from '../src/data/historical-franchises';
import { loadHistoricalDatasetFromDisk } from '../src/lib/historical-seed';

const VALID_ROLES = new Set(['Batter', 'Bowler', 'All-Rounder', 'Wicketkeeper']);

export function validateHistoricalDataset(): { ok: boolean; errors: string[]; warnings: string[] } {
  const dataset = loadHistoricalDatasetFromDisk();
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Master players validation & duplicate check
  const playerIds = new Set<string>();
  for (const p of dataset.players) {
    if (!p.id || !p.fullName) {
      errors.push(`Invalid player record missing id or fullName: ${JSON.stringify(p)}`);
    }
    if (playerIds.has(p.id)) {
      errors.push(`Duplicate master player ID: ${p.id}`);
    }
    playerIds.add(p.id);
    if (!p.nationality || p.nationality.trim().length === 0) {
      errors.push(`Missing nationality for player ${p.id}`);
    }
    if (!VALID_ROLES.has(p.primaryRole)) {
      errors.push(`Invalid role "${p.primaryRole}" for player ${p.id}`);
    }
  }

  // 2. Seasons 2008-2026 coverage
  const seasonYears = new Set(dataset.seasons.map((s) => s.seasonYear));
  for (let y = 2008; y <= 2026; y++) {
    if (!seasonYears.has(y)) {
      errors.push(`Missing season metadata for ${y}`);
    }
  }

  // 3. Auction pools validation
  const seenPoolKey = new Set<string>();
  const ordersByYear = new Map<number, Set<number>>();
  const validFranchisesByYear = new Map<number, Set<string>>();
  for (let y = 2008; y <= 2026; y++) {
    validFranchisesByYear.set(
      y,
      new Set(getFranchisesForYear(y).map((f) => f.franchiseId))
    );
  }

  for (const entry of dataset.auctionPools) {
    const key = `${entry.seasonYear}:${entry.playerId}`;
    if (seenPoolKey.has(key)) {
      errors.push(`Duplicate auction pool entry for ${key}`);
    }
    seenPoolKey.add(key);

    if (!playerIds.has(entry.playerId)) {
      errors.push(`Pool entry ${entry.id} references unknown playerId ${entry.playerId}`);
    }
    if (!Number.isInteger(entry.basePriceLakhs) || entry.basePriceLakhs <= 0) {
      errors.push(`Missing/invalid base price on ${entry.id}: ${entry.basePriceLakhs}`);
    }
    if (!Number.isInteger(entry.auctionOrder) || entry.auctionOrder <= 0) {
      errors.push(`Missing/invalid auction order on ${entry.id}: ${entry.auctionOrder}`);
    }
    const yearOrders = ordersByYear.get(entry.seasonYear) ?? new Set<number>();
    if (yearOrders.has(entry.auctionOrder)) {
      errors.push(`Duplicate auctionOrder ${entry.auctionOrder} in year ${entry.seasonYear}`);
    }
    yearOrders.add(entry.auctionOrder);
    ordersByYear.set(entry.seasonYear, yearOrders);

    if (
      entry.historicalSoldPriceLakhs !== null &&
      entry.basePriceLakhs > entry.historicalSoldPriceLakhs
    ) {
      errors.push(
        `Base price (${entry.basePriceLakhs}) exceeds sold price (${entry.historicalSoldPriceLakhs}) on ${entry.id}`
      );
    }

    if (entry.previousFranchiseId) {
      const prevYear = entry.seasonYear - 1;
      const validCurr = validFranchisesByYear.get(entry.seasonYear)!;
      const validPrev = prevYear >= 2008 ? validFranchisesByYear.get(prevYear)! : new Set<string>();
      if (!validCurr.has(entry.previousFranchiseId) && !validPrev.has(entry.previousFranchiseId)) {
        errors.push(
          `Invalid previousFranchiseId ${entry.previousFranchiseId} in pool entry ${entry.id}`
        );
      }
    }
  }

  for (let y = 2008; y <= 2026; y++) {
    const cnt = dataset.auctionPools.filter((e) => e.seasonYear === y).length;
    if (cnt === 0) {
      errors.push(`Year ${y} has 0 auction pool entries.`);
    }
  }

  // 4. Previous-season squads validation
  const seenPrevKey = new Set<string>();
  const seenPrevPlayerYear = new Map<string, string>();
  const prevCountByYear = new Map<number, number>();
  for (const sq of dataset.previousSeasonSquads) {
    if (sq.auctionYear === 2008) {
      errors.push(`2008 must not have previous-season squads (found ${sq.id})`);
    }
    if (sq.sourceSeasonYear !== sq.auctionYear - 1) {
      errors.push(
        `Invalid sourceSeasonYear ${sq.sourceSeasonYear} for auctionYear ${sq.auctionYear}`
      );
    }
    const validCurr = validFranchisesByYear.get(sq.auctionYear);
    if (!validCurr || !validCurr.has(sq.franchiseId)) {
      errors.push(`Invalid franchise-year combination in previous_season_squads: ${sq.id}`);
    }
    if (!playerIds.has(sq.playerId)) {
      errors.push(`Previous squad ${sq.id} references unknown playerId ${sq.playerId}`);
    }
    const pk = `${sq.auctionYear}:${sq.franchiseId}:${sq.playerId}`;
    if (seenPrevKey.has(pk)) {
      errors.push(`Duplicate previous-season squad entry: ${pk}`);
    }
    seenPrevKey.add(pk);

    const pyKey = `${sq.auctionYear}:${sq.playerId}`;
    const prevTeam = seenPrevPlayerYear.get(pyKey);
    if (prevTeam && prevTeam !== sq.franchiseId) {
      errors.push(
        `Player ${sq.playerId} appears in multiple franchises (${prevTeam}, ${sq.franchiseId}) in auctionYear ${sq.auctionYear}`
      );
    }
    seenPrevPlayerYear.set(pyKey, sq.franchiseId);

    prevCountByYear.set(sq.auctionYear, (prevCountByYear.get(sq.auctionYear) ?? 0) + 1);
  }

  for (let y = 2009; y <= 2026; y++) {
    if ((prevCountByYear.get(y) ?? 0) === 0) {
      errors.push(`Missing previous-season squad data for auction year ${y}`);
    }
  }

  // Check for placeholder/unknown nationalities
  const unknownNat = dataset.players.filter((p) => !p.nationality || p.nationality === 'Unknown');
  if (unknownNat.length > 0) {
    warnings.push(`${unknownNat.length} players have Unknown nationality.`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

if (require.main === module) {
  const res = validateHistoricalDataset();
  console.log(`Validation ${res.ok ? 'PASSED' : 'FAILED'}`);
  if (res.warnings.length > 0) {
    console.warn('Warnings:', res.warnings);
  }
  if (!res.ok) {
    console.error('Errors:', res.errors.slice(0, 25));
    process.exit(1);
  }
}
