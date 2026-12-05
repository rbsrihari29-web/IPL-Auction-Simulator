import { describe, expect, it } from 'vitest';
import { getFranchisesForYear } from '@/data/historical-franchises';
import { loadHistoricalDatasetFromDisk } from '@/lib/historical-seed';
import { validateHistoricalDataset } from '../scripts/validate-historical-data';

describe('Historical IPL Data (2008–2026)', () => {
  it('passes full dataset integrity validation with zero errors', () => {
    const result = validateHistoricalDataset();
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('uses exact historical franchises and names per year', () => {
    const f2008 = getFranchisesForYear(2008).map((f) => f.displayName);
    expect(f2008).toContain('Deccan Chargers');
    expect(f2008).toContain('Delhi Daredevils');
    expect(f2008).toContain('Kings XI Punjab');
    expect(f2008).not.toContain('Gujarat Titans');
    expect(f2008).not.toContain('Sunrisers Hyderabad');

    const f2011 = getFranchisesForYear(2011).map((f) => f.displayName);
    expect(f2011).toContain('Kochi Tuskers Kerala');
    expect(f2011).toContain('Pune Warriors India');
    expect(f2011).toHaveLength(10);

    const f2014 = getFranchisesForYear(2014).map((f) => f.displayName);
    expect(f2014).toContain('Sunrisers Hyderabad');
    expect(f2014).not.toContain('Deccan Chargers');
    expect(f2014).not.toContain('Pune Warriors India');
    expect(f2014).not.toContain('Gujarat Lions');
    expect(f2014).toHaveLength(8);

    const f2016 = getFranchisesForYear(2016).map((f) => f.displayName);
    expect(f2016).toContain('Gujarat Lions');
    expect(f2016).toContain('Rising Pune Supergiants');
    expect(f2016).not.toContain('Chennai Super Kings');
    expect(f2016).not.toContain('Rajasthan Royals');

    const f2017 = getFranchisesForYear(2017).map((f) => f.displayName);
    expect(f2017).toContain('Rising Pune Supergiant');

    const f2022 = getFranchisesForYear(2022).map((f) => f.displayName);
    expect(f2022).toContain('Gujarat Titans');
    expect(f2022).toContain('Lucknow Super Giants');
    expect(f2022).toContain('Royal Challengers Bangalore');
    expect(f2022).toHaveLength(10);

    const f2024 = getFranchisesForYear(2024).map((f) => f.displayName);
    expect(f2024).toContain('Royal Challengers Bengaluru');
  });

  it('keeps 2008 previous-season squads empty and populates 2009–2026 from prior year', () => {
    const dataset = loadHistoricalDatasetFromDisk();
    const prev2008 = dataset.previousSeasonSquads.filter((s) => s.auctionYear === 2008);
    expect(prev2008).toHaveLength(0);

    for (let year = 2009; year <= 2026; year++) {
      const prevForYear = dataset.previousSeasonSquads.filter((s) => s.auctionYear === year);
      expect(prevForYear.length).toBeGreaterThan(0);
      expect(prevForYear.every((s) => s.sourceSeasonYear === year - 1)).toBe(true);
    }
  });

  it('has non-empty auction pools for every year 2008–2026 without duplicates', () => {
    const dataset = loadHistoricalDatasetFromDisk();
    for (let year = 2008; year <= 2026; year++) {
      const pool = dataset.auctionPools.filter((p) => p.seasonYear === year);
      expect(pool.length).toBeGreaterThan(0);
      const uniqueIds = new Set(pool.map((p) => p.playerId));
      expect(uniqueIds.size).toBe(pool.length);
    }
  });

  it('has zero abbreviated Cricsheet duplicate slugs and verified 2026/2025 contract salaries', () => {
    const dataset = loadHistoricalDatasetFromDisk();
    const playerIds = new Set(dataset.players.map((p) => p.id));
    expect(playerIds.has('v-kohli')).toBe(false);
    expect(playerIds.has('rg-sharma')).toBe(false);
    expect(playerIds.has('bb-mccullum')).toBe(false);
    expect(playerIds.has('jh-kallis')).toBe(false);

    const ruturaj2026 = dataset.previousSeasonSquads.find(
      (s) => s.auctionYear === 2026 && s.franchiseId === 'CSK' && s.playerId === 'ruturaj-gaikwad'
    );
    expect(ruturaj2026?.contractSalaryLakhs).toBe(1800);
    expect(ruturaj2026?.isCapped).toBe(true);

    const kohli2026 = dataset.previousSeasonSquads.find(
      (s) => s.auctionYear === 2026 && s.franchiseId === 'RCB' && s.playerId === 'virat-kohli'
    );
    expect(kohli2026?.contractSalaryLakhs).toBe(2100);
    expect(kohli2026?.isCapped).toBe(true);

    const dhoni2026 = dataset.previousSeasonSquads.find(
      (s) => s.auctionYear === 2026 && s.franchiseId === 'CSK' && s.playerId === 'ms-dhoni'
    );
    expect(dhoni2026?.contractSalaryLakhs).toBe(400);
    expect(dhoni2026?.isCapped).toBe(false);

    const byId = new Map(dataset.players.map((p) => [p.id, p]));
    expect(byId.get('shahbaz-ahmed')?.primaryRole).toBe('All-Rounder');
    expect(byId.has('shahbaz-ahamad')).toBe(false);
    expect(byId.get('nitish-kumar-reddy')?.primaryRole).toBe('All-Rounder');
    expect(byId.get('mahesh-pithiya')?.primaryRole).toBe('Bowler');
    expect(byId.get('sarfaraz-khan')?.primaryRole).toBe('Batter');
    expect(byId.get('jake-fraser-mcgurk')?.primaryRole).toBe('Batter');
    expect(byId.get('jake-fraser-mcgurk')?.nationality).toBe('Australia');
    expect(byId.get('jofra-archer')?.primaryRole).toBe('Bowler');
    expect(byId.get('taskin-ahmed')?.nationality).toBe('Bangladesh');
    expect(byId.get('taskin-ahmed')?.isOverseas).toBe(true);
  });
});
