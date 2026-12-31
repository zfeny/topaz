export const methods = ["STRAIGHT_LINE", "SYD", "MARKET_VALUED"] as const;
const SUPPORTED_CURRENCIES: ReadonlySet<string> = new Set(
  typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("currency") : [],
);
export function isValidCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  if (SUPPORTED_CURRENCIES.size > 0) return SUPPORTED_CURRENCIES.has(code);
  return true;
}

export class DomainError extends Error {}
export function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DomainError(message);
}
export function integer(n: number) {
  requireThat(Number.isSafeInteger(n), "Amount or count exceeds safe integer precision");
  return n;
}
export function exact(n: bigint) { return integer(Number(n)); }
export function fraction(currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits!;
}
// Interpret the quoted decimal rate exactly, including currency-specific minor-unit scales.
export function convert(amount: number, currency: string, rate: number, toBase: boolean, markupBps = 0, baseCurrency = "CNY") {
  integer(amount);
  requireThat(Number.isFinite(rate) && rate > 0, "Invalid FX rate");
  requireThat(integer(markupBps) >= 0, "Invalid FX markup");
  if (currency === baseCurrency) {
    requireThat(rate === 1, `${baseCurrency} base rate must be one`);
    return amount;
  }
  const digits = fraction(currency);
  const baseDigits = fraction(baseCurrency);
  const [mantissa, exponent = "0"] = rate.toString().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const power = Number(exponent) - decimal.length + baseDigits - digits;
  let numerator = BigInt(whole + decimal) * 10n ** BigInt(Math.max(0, power));
  let denominator = 10n ** BigInt(Math.max(0, -power));
  if (markupBps) {
    numerator *= 10000n + BigInt(markupBps);
    denominator *= 10000n;
  }
  if (!toBase) [numerator, denominator] = [denominator, numerator];
  const rounded = (BigInt(Math.abs(amount)) * numerator * 2n + denominator) / (2n * denominator);
  requireThat(amount === 0 || rounded > 0n, "FX conversion rounds to zero");
  return exact(amount < 0 ? -rounded : rounded);
}
