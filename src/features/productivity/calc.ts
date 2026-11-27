// Safe arithmetic evaluator: a recursive-descent parser, no eval().
// Supports + - * / % ^, parentheses, unary minus, constants pi and e, and functions
// sqrt abs round floor ceil sin cos tan asin acos atan log (base 10) ln exp.

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  log: Math.log10,
  ln: Math.log,
  exp: Math.exp,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export function evaluate(input: string): number {
  const s = input.replace(/\s+/g, "").replace(/×/g, "*").replace(/÷/g, "/").replace(/,/g, ".");
  let i = 0;
  const peek = () => s[i];
  const eat = (c: string) => {
    if (s[i] === c) {
      i++;
      return true;
    }
    return false;
  };
  const expr = (): number => {
    let v = term();
    for (;;) {
      if (eat("+")) v += term();
      else if (eat("-")) v -= term();
      else return v;
    }
  };
  const term = (): number => {
    let v = unary();
    for (;;) {
      if (eat("*")) v *= unary();
      else if (eat("/")) v /= unary();
      else if (eat("%")) v %= unary();
      else return v;
    }
  };
  // Unary minus binds looser than ^, so -2^2 is -(2^2) = -4, as in mathematics.
  const unary = (): number => (eat("-") ? -unary() : eat("+") ? unary() : power());
  const power = (): number => {
    const b = atom();
    return eat("^") ? Math.pow(b, unary()) : b;
  };
  const atom = (): number => {
    if (eat("(")) {
      const v = expr();
      if (!eat(")")) throw new Error("missing )");
      return v;
    }
    const num = /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) {
      i += num[0].length;
      return parseFloat(num[0]);
    }
    const id = /^[a-z]+/i.exec(s.slice(i));
    if (id) {
      const name = id[0].toLowerCase();
      i += id[0].length;
      // Own properties only: `in` would also accept names like "constructor".
      if (Object.hasOwn(CONSTS, name)) return CONSTS[name];
      if (Object.hasOwn(FUNCS, name)) {
        if (!eat("(")) throw new Error(`${name} needs (…)`);
        const v = expr();
        if (!eat(")")) throw new Error("missing )");
        return FUNCS[name](v);
      }
      throw new Error(`unknown name ${name}`);
    }
    throw new Error(peek() ? `unexpected “${peek()}”` : "incomplete expression");
  };
  if (!s) throw new Error("empty");
  const v = expr();
  if (i < s.length) throw new Error(`unexpected “${s[i]}”`);
  return v;
}

export const UNITS: Record<string, Record<string, number>> = {
  Length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  Mass: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, oz: 0.028349523125, lb: 0.45359237 },
  "Data size": { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KiB: 1024, MiB: 1048576, GiB: 1073741824, TiB: 1099511627776, bit: 0.125 },
  "Data rate": { "bit/s": 0.125, "kbit/s": 125, "Mbit/s": 125000, "Gbit/s": 1.25e8, "B/s": 1, "KB/s": 1e3, "MB/s": 1e6, "MiB/s": 1048576 },
  Time: { ms: 0.001, s: 1, min: 60, h: 3600, day: 86400, week: 604800 },
  Speed: { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704, knot: 0.514444 },
  Area: { "m²": 1, "km²": 1e6, "cm²": 1e-4, ha: 1e4, acre: 4046.8564224, "ft²": 0.09290304 },
  Volume: { ml: 0.001, l: 1, "m³": 1000, "US gal": 3.785411784, "UK gal": 4.54609, "US cup": 0.2365882365 },
  Temperature: { "°C": 1, "°F": 1, K: 1 },
};

export function convert(category: string, value: number, from: string, to: string): number {
  if (category === "Temperature") {
    const c = from === "°C" ? value : from === "°F" ? ((value - 32) * 5) / 9 : value - 273.15;
    return to === "°C" ? c : to === "°F" ? (c * 9) / 5 + 32 : c + 273.15;
  }
  const t = UNITS[category];
  return (value * t[from]) / t[to];
}

export function format(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a < 1e-6 || a >= 1e15)) return n.toExponential(8).replace(/\.?0+e/, "e");
  return Number(n.toPrecision(12)).toString();
}
