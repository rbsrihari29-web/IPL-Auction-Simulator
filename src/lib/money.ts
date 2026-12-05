/**
 * Formatting helpers for INR Lakhs stored as integers.
 * 1 Crore = 100 Lakhs.
 */

export function formatLakhs(lakhs: number | null | undefined): string {
  if (lakhs === null || lakhs === undefined) return '—';
  if (lakhs === 0) return '₹0';
  if (lakhs >= 100) {
    const crores = lakhs / 100;
    const formatted = Number.isInteger(crores)
      ? crores.toFixed(0)
      : crores.toFixed(2).replace(/0$/, '');
    return `₹${formatted} Cr`;
  }
  return `₹${lakhs} L`;
}

export function formatLakhsShort(lakhs: number | null | undefined): string {
  return formatLakhs(lakhs);
}

/**
 * Parse a user-entered Crore string (e.g. "7.5" or "7.25") into integer Lakhs.
 * Returns null if invalid or not aligned to ₹5 Lakh (0.05 Cr) steps.
 */
export function parseCroresToLakhs(input: string): number | null {
  const cleaned = input.trim().replace(/^₹\s*/i, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const crores = Number(cleaned);
  if (!Number.isFinite(crores) || crores <= 0) return null;
  const lakhs = Math.round(crores * 100);
  if (lakhs % 5 !== 0) return null;
  return lakhs;
}
