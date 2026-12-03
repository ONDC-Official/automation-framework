/**
 * Exact rational arithmetic on BigInt. The spec requires the interest computation to be exact
 * ("The arithmetic is exact, and a value is rounded only where a step says so"), so no float
 * ever touches a figure.
 */
export class Ratio {
  readonly num: bigint;
  readonly den: bigint;

  private constructor(num: bigint, den: bigint) {
    if (den === 0n) throw new RangeError("division by zero");
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    const g = gcd(num < 0n ? -num : num, den);
    this.num = num / g;
    this.den = den / g;
  }

  static of(num: bigint | number, den: bigint | number = 1n): Ratio {
    return new Ratio(BigInt(num), BigInt(den));
  }

  static readonly ZERO = Ratio.of(0);
  static readonly ONE = Ratio.of(1);

  /** A decimal string as the spec writes money and rates: `-?[0-9]+(\.[0-9]+)?`. */
  static decimal(text: string): Ratio {
    const m = /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(text);
    if (!m) throw new RangeError(`not a decimal: ${text}`);
    const frac = m[3] ?? "";
    const value = BigInt(m[2]! + frac) * (m[1] === "-" ? -1n : 1n);
    return new Ratio(value, 10n ** BigInt(frac.length));
  }

  /** A percentage string (`8.00`) as a fraction (2/25). */
  static percent(text: string): Ratio {
    return Ratio.decimal(text).div(Ratio.of(100));
  }

  add(o: Ratio): Ratio {
    return new Ratio(this.num * o.den + o.num * this.den, this.den * o.den);
  }
  sub(o: Ratio): Ratio {
    return new Ratio(this.num * o.den - o.num * this.den, this.den * o.den);
  }
  mul(o: Ratio): Ratio {
    return new Ratio(this.num * o.num, this.den * o.den);
  }
  div(o: Ratio): Ratio {
    return new Ratio(this.num * o.den, this.den * o.num);
  }
  pow(n: number): Ratio {
    let out = Ratio.ONE;
    for (let i = 0; i < n; i++) out = out.mul(this);
    return out;
  }
  cmp(o: Ratio): number {
    const d = this.num * o.den - o.num * this.den;
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  }
  eq(o: Ratio): boolean {
    return this.cmp(o) === 0;
  }
  isNegative(): boolean {
    return this.num < 0n;
  }
  static max(a: Ratio, b: Ratio): Ratio {
    return a.cmp(b) >= 0 ? a : b;
  }

  /**
   * Rounds to `places` decimals by a Compounding.roundingRule, on the exact value:
   * HALF_UP_TO_PAISA (half away from zero), HALF_EVEN_TO_PAISA, TRUNCATE_TO_PAISA (toward zero).
   */
  round(rule: RoundingRule, places = 2): Ratio {
    const scale = 10n ** BigInt(places);
    const negative = this.num < 0n;
    const abs = negative ? -this.num : this.num;
    const scaledNum = abs * scale;
    let whole = scaledNum / this.den;
    const rest = scaledNum % this.den;
    const twice = 2n * rest;
    if (rule === "HALF_UP_TO_PAISA") {
      if (twice >= this.den) whole += 1n;
    } else if (rule === "HALF_EVEN_TO_PAISA") {
      if (twice > this.den || (twice === this.den && whole % 2n === 1n)) whole += 1n;
    } else if (rule !== "TRUNCATE_TO_PAISA") {
      throw new RangeError(`unknown rounding rule ${String(rule)}`);
    }
    return new Ratio(negative ? -whole : whole, scale);
  }

  /** Exactly `places` decimals; the value must already be representable at that scale. */
  toFixed(places = 2): string {
    const scale = 10n ** BigInt(places);
    if ((this.num * scale) % this.den !== 0n) throw new RangeError(`${this.num}/${this.den} is not exact at ${places} places; round it first`);
    const scaled = (this.num * scale) / this.den;
    const negative = scaled < 0n;
    const digits = (negative ? -scaled : scaled).toString().padStart(places + 1, "0");
    const int = digits.slice(0, digits.length - places);
    const frac = digits.slice(digits.length - places);
    return `${negative ? "-" : ""}${int}${places > 0 ? "." + frac : ""}`;
  }

  toString(): string {
    return this.den === 1n ? this.num.toString() : `${this.num}/${this.den}`;
  }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a === 0n ? 1n : a;
}

export type RoundingRule = "HALF_UP_TO_PAISA" | "HALF_EVEN_TO_PAISA" | "TRUNCATE_TO_PAISA";
