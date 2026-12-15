/**
 * `Money` arithmetic in paise, exactly (BigInt). The engine never computes interest; it scales a
 * fixture's reference figure, takes a minimum, and compares amounts.
 */
import { isRecord } from "../json.js";

const AMOUNT = /^(-?)(\d+)(?:\.(\d+))?$/;

export interface Money {
  amount: string;
  currency: string;
  minorUnits: number;
}

/** `"500000.00"` → `50000000n`. Throws for more than two decimals or a non-decimal. */
export function toPaise(amount: string): bigint {
  const m = AMOUNT.exec(amount);
  if (!m) throw new RangeError(`${JSON.stringify(amount)} is not a decimal amount`);
  const fraction = m[3] ?? "";
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) throw new RangeError(`${amount} has more than two decimals`);
  const paise = BigInt(m[2] as string) * 100n + BigInt((fraction + "00").slice(0, 2));
  return m[1] === "-" ? -paise : paise;
}

/** `50000000n` → `"500000.00"`. */
export function fromPaise(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return `${negative ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

export function inr(paise: bigint): Money {
  return { amount: fromPaise(paise), currency: "INR", minorUnits: 2 };
}

/** `value × numerator ÷ denominator`, rounded half up to the paisa. */
export function scaleHalfUp(value: bigint, numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError("division by zero");
  const product = value * numerator;
  const q = product / denominator;
  const r = product % denominator;
  return 2n * (r < 0n ? -r : r) >= (denominator < 0n ? -denominator : denominator) ? q + (product < 0n ? -1n : 1n) : q;
}

/** True when two `Money` values are the same amount in the same currency (`"5.0"` equals `"5.00"`). */
export function moneyEqual(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return false;
  if (a.currency !== b.currency || a.minorUnits !== b.minorUnits) return false;
  if (typeof a.amount !== "string" || typeof b.amount !== "string") return false;
  try {
    return toPaise(a.amount) === toPaise(b.amount);
  } catch {
    return false;
  }
}
