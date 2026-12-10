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
export function convert(amount: number, currency: string, rate: number, toBase: boolean, markupBps = 0) {
  integer(amount);
  if (currency === "CNY") return amount;
  const digits = fraction(currency);
  const [mantissa, exponent = "0"] = rate.toString().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const power = Number(exponent) - decimal.length + 2 - digits;
  let numerator = BigInt(whole + decimal) * 10n ** BigInt(Math.max(0, power));
  let denominator = 10n ** BigInt(Math.max(0, -power));
  if (markupBps) {
    numerator *= 10000n + BigInt(markupBps);
    denominator *= 10000n;
  }
  if (!toBase) [numerator, denominator] = [denominator, numerator];
  const rounded = (BigInt(Math.abs(amount)) * numerator * 2n + denominator) / (2n * denominator);
  return exact(amount < 0 ? -rounded : rounded);
}
