export interface CanonicalFranchise {
  id: string;
  canonicalName: string;
  shortCode: string;
  accentHex: string;
  foundedYear: number;
  defunctYear: number | null;
}

export interface SeasonFranchiseEntry {
  seasonYear: number;
  franchiseId: string;
  displayName: string;
  shortCode: string;
  accentHex: string;
}

export const CANONICAL_FRANCHISES: CanonicalFranchise[] = [
  { id: 'CSK', canonicalName: 'Chennai Super Kings', shortCode: 'CSK', accentHex: '#FACC15', foundedYear: 2008, defunctYear: null },
  { id: 'MI', canonicalName: 'Mumbai Indians', shortCode: 'MI', accentHex: '#3B82F6', foundedYear: 2008, defunctYear: null },
  { id: 'RCB', canonicalName: 'Royal Challengers Bengaluru', shortCode: 'RCB', accentHex: '#EF4444', foundedYear: 2008, defunctYear: null },
  { id: 'KKR', canonicalName: 'Kolkata Knight Riders', shortCode: 'KKR', accentHex: '#A855F7', foundedYear: 2008, defunctYear: null },
  { id: 'RR', canonicalName: 'Rajasthan Royals', shortCode: 'RR', accentHex: '#EC4899', foundedYear: 2008, defunctYear: null },
  { id: 'DC_DEL', canonicalName: 'Delhi Capitals', shortCode: 'DC', accentHex: '#2563EB', foundedYear: 2008, defunctYear: null },
  { id: 'KXIP', canonicalName: 'Punjab Kings', shortCode: 'PBKS', accentHex: '#F43F5E', foundedYear: 2008, defunctYear: null },
  { id: 'DC_HYD', canonicalName: 'Deccan Chargers', shortCode: 'DEC', accentHex: '#64748B', foundedYear: 2008, defunctYear: 2012 },
  { id: 'KTK', canonicalName: 'Kochi Tuskers Kerala', shortCode: 'KTK', accentHex: '#F97316', foundedYear: 2011, defunctYear: 2011 },
  { id: 'PWI', canonicalName: 'Pune Warriors India', shortCode: 'PWI', accentHex: '#06B6D4', foundedYear: 2011, defunctYear: 2013 },
  { id: 'SRH', canonicalName: 'Sunrisers Hyderabad', shortCode: 'SRH', accentHex: '#FB923C', foundedYear: 2013, defunctYear: null },
  { id: 'RPS', canonicalName: 'Rising Pune Supergiant', shortCode: 'RPS', accentHex: '#C084FC', foundedYear: 2016, defunctYear: 2017 },
  { id: 'GL', canonicalName: 'Gujarat Lions', shortCode: 'GL', accentHex: '#F59E0B', foundedYear: 2016, defunctYear: 2017 },
  { id: 'GT', canonicalName: 'Gujarat Titans', shortCode: 'GT', accentHex: '#38BDF8', foundedYear: 2022, defunctYear: null },
  { id: 'LSG', canonicalName: 'Lucknow Super Giants', shortCode: 'LSG', accentHex: '#14B8A6', foundedYear: 2022, defunctYear: null },
];

const FRANCHISE_MAP = new Map(CANONICAL_FRANCHISES.map((f) => [f.id, f]));

/**
 * Exact historically participating franchises and their season-specific names for 2008–2026.
 */
export function getFranchisesForYear(year: number): SeasonFranchiseEntry[] {
  if (year < 2008 || year > 2026) {
    throw new Error(`Unsupported IPL season year: ${year}. Supported range is 2008–2026.`);
  }

  const entries: SeasonFranchiseEntry[] = [];
  const push = (franchiseId: string, displayName?: string, shortCode?: string) => {
    const base = FRANCHISE_MAP.get(franchiseId)!;
    entries.push({
      seasonYear: year,
      franchiseId,
      displayName: displayName ?? base.canonicalName,
      shortCode: shortCode ?? base.shortCode,
      accentHex: base.accentHex,
    });
  };

  // CSK & RR: 2008–2015, 2018–2026 (suspended 2016–2017)
  if (year !== 2016 && year !== 2017) {
    push('CSK');
  }

  // Delhi Daredevils (2008–2018) -> Delhi Capitals (2019–2026)
  push(
    'DC_DEL',
    year <= 2018 ? 'Delhi Daredevils' : 'Delhi Capitals',
    year <= 2018 ? 'DD' : 'DC'
  );

  // Deccan Chargers (2008–2012) -> Sunrisers Hyderabad (2013–2026)
  if (year <= 2012) {
    push('DC_HYD');
  } else {
    push('SRH');
  }

  // Gujarat Titans (2022–2026)
  if (year >= 2022) {
    push('GT');
  }

  // Gujarat Lions (2016–2017)
  if (year === 2016 || year === 2017) {
    push('GL');
  }

  // Kings XI Punjab (2008–2020) -> Punjab Kings (2021–2026)
  push(
    'KXIP',
    year <= 2020 ? 'Kings XI Punjab' : 'Punjab Kings',
    year <= 2020 ? 'KXIP' : 'PBKS'
  );

  // Kochi Tuskers Kerala (2011 only)
  if (year === 2011) {
    push('KTK');
  }

  // Kolkata Knight Riders (2008–2026)
  push('KKR');

  // Lucknow Super Giants (2022–2026)
  if (year >= 2022) {
    push('LSG');
  }

  // Mumbai Indians (2008–2026)
  push('MI');

  // Pune Warriors India (2011–2013)
  if (year >= 2011 && year <= 2013) {
    push('PWI');
  }

  // Rajasthan Royals: 2008–2015, 2018–2026
  if (year !== 2016 && year !== 2017) {
    push('RR');
  }

  // Rising Pune Supergiants (2016) / Rising Pune Supergiant (2017)
  if (year === 2016 || year === 2017) {
    push('RPS', year === 2016 ? 'Rising Pune Supergiants' : 'Rising Pune Supergiant', 'RPS');
  }

  // Royal Challengers Bangalore (2008–2023) -> Royal Challengers Bengaluru (2024–2026)
  push(
    'RCB',
    year <= 2023 ? 'Royal Challengers Bangalore' : 'Royal Challengers Bengaluru',
    'RCB'
  );

  return entries.sort((a, b) => a.displayName.localeCompare(b.displayName));
}
