/**
 * Money is whole paise (integers) everywhere. Energy for billing is whole watt-hours.
 * Rounding is half-up, per line (open question 26).
 */

/** a / b rounded half-up, for a >= 0 and b > 0, both safe integers. */
export function divHalfUp(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b <= 0) throw new RangeError(`divHalfUp(${a}, ${b})`);
  return Math.floor((2 * a + b) / (2 * b));
}

/** kWh as sent by a meter (e.g. 1234.56) to whole Wh, avoiding floating-point drift. */
export const kwhToWh = (kwh: number): number => Math.round(kwh * 1000);

/** Energy charge: usage (Wh) × rate (paise per kWh), rounded half-up to whole paise. */
export const energyChargePaise = (usageWh: number, ratePaisePerKwh: number): number => divHalfUp(usageWh * ratePaisePerKwh, 1000);

/** GST on an amount: rate in basis points (1800 = 18 %), rounded half-up. */
export const gstPaise = (amountPaise: number, rateBp: number): number => divHalfUp(amountPaise * rateBp, 10000);

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** ₹1,23,456.78 */
export const formatRupees = (paise: number): string => inr.format(paise / 100);

/** "12.345" kWh from Wh, with Indian digit grouping. */
export const formatKwh = (wh: number, decimals = 2): string =>
  new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(wh / 1000);

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n: number) => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const below1000 = (n: number) => {
  const h = Math.floor(n / 100); const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? below100(r) : ''].filter(Boolean).join(' ');
};

/** Indian numbering in words: crore, lakh, thousand. */
export function numberInWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000); n %= 1_00_00_000;
  const lakh = Math.floor(n / 1_00_000); n %= 1_00_000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(`${numberInWords(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  return parts.join(' ');
}

/** "Rupees One Thousand Two Hundred Thirty Four and Fifty Six Paise Only" */
export function rupeesInWords(paise: number): string {
  const r = Math.floor(paise / 100); const p = paise % 100;
  return `Rupees ${numberInWords(r)}${p ? ` and ${below100(p)} Paise` : ''} Only`;
}
