// Python-compatibility helpers for the Node port. The Node scripts mirror the Python ones
// line for line, so where Python and JavaScript disagree (rounding, float formatting,
// modulo, dict key order, string slicing by code point, JSON layout) we do it the Python way.
// That keeps `node scripts/x.mjs` and `python3 scripts/x.py` output identical.

// ---------------------------------------------------------------- objects / key order

// JSON.parse puts integer-like keys ("6", "10") first in numeric order. Python keeps file
// order, and the scripts depend on it (e.g. "latest tested version" = last key). Objects
// whose order differs from JS's default get their real order recorded here.
const ORDER = new WeakMap();
// Objects whose numeric values are Python floats (printed as "100.0", not "100").
const FLOATS = new WeakSet();

export const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
export const keys = (o) => ORDER.get(o) || Object.keys(o);
export const values = (o) => keys(o).map((k) => o[k]);
export const entries = (o) => keys(o).map((k) => [k, o[k]]);
export const isIntKey = (k) => /^(0|[1-9]\d{0,8})$/.test(k);

/** Build a plain object from [key, value] pairs, keeping the pair order. */
export function ordered(pairs) {
  const o = {};
  const ks = [];
  for (const [k, v] of pairs) {
    if (!hasOwn(o, k)) ks.push(k);
    o[k] = v;
  }
  if (ks.some(isIntKey)) ORDER.set(o, ks);
  return o;
}

export function markFloats(o) {
  FLOATS.add(o);
  return o;
}

/** JSON.parse that preserves source key order (see ORDER). */
export function parseJSON(text) {
  let i = 0;
  const n = text.length;
  const ws = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else break;
    }
  };
  const fail = (msg) => {
    throw new SyntaxError(`${msg} at offset ${i}`);
  };
  const str = () => {
    const start = i;
    i++; // opening quote
    let simple = true;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 34) break;
      if (c === 92) {
        simple = false;
        i += 2;
      } else i++;
    }
    if (i >= n) fail("unterminated string");
    i++;
    const raw = text.slice(start, i);
    return simple ? raw.slice(1, -1) : JSON.parse(raw);
  };
  const val = () => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const o = {};
      const ks = [];
      let intKey = false;
      ws();
      if (text[i] === "}") {
        i++;
        return o;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("expected key");
        const k = str();
        ws();
        if (text[i] !== ":") fail("expected ':'");
        i++;
        const v = val();
        if (!hasOwn(o, k)) ks.push(k);
        if (isIntKey(k)) intKey = true;
        o[k] = v;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          break;
        }
        fail("expected ',' or '}'");
      }
      if (intKey) ORDER.set(o, ks);
      return o;
    }
    if (c === "[") {
      i++;
      const a = [];
      ws();
      if (text[i] === "]") {
        i++;
        return a;
      }
      for (;;) {
        a.push(val());
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          break;
        }
        fail("expected ',' or ']'");
      }
      return a;
    }
    if (c === '"') return str();
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 40));
    if (!m) fail("unexpected token");
    i += m[0].length;
    return JSON.parse(m[0]);
  };
  const out = val();
  ws();
  if (i < n) fail("trailing data");
  return out;
}

/** json.dumps(obj, indent=..., sort_keys=..., ensure_ascii=False) with Python's exact layout. */
export function dumps(obj, { indent = null, sortKeys = false, ensureAscii = false } = {}) {
  const itemSep = indent === null ? ", " : ",";
  const enc = (s) => {
    let out = JSON.stringify(s);
    if (ensureAscii) out = out.replace(/[\u007f-￿]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
    return out;
  };
  const num = (x, isFloat) => {
    if (Number.isNaN(x)) return "NaN";
    if (x === Infinity) return "Infinity";
    if (x === -Infinity) return "-Infinity";
    return isFloat ? floatRepr(x) : String(x);
  };
  const rec = (v, level, isFloat) => {
    if (v === null || v === undefined) return "null";
    if (v === true) return "true";
    if (v === false) return "false";
    if (typeof v === "number") return num(v, isFloat);
    if (typeof v === "string") return enc(v);
    const nl = indent === null ? "" : "\n" + " ".repeat(indent * (level + 1));
    const close = indent === null ? "" : "\n" + " ".repeat(indent * level);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return "[" + nl + v.map((x) => rec(x, level + 1, false)).join(itemSep + nl) + close + "]";
    }
    let ks = keys(v).filter((k) => v[k] !== undefined);
    if (sortKeys) ks = [...ks].sort(cmp);
    if (!ks.length) return "{}";
    const fl = FLOATS.has(v);
    return "{" + nl + ks.map((k) => enc(k) + ": " + rec(v[k], level + 1, fl)).join(itemSep + nl) + close + "}";
  };
  return rec(obj, 0, false);
}

// ---------------------------------------------------------------- numbers

/** Python repr() of a float: 100.0, 6.25, 1e-05 … */
export function floatRepr(x) {
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return x.toFixed(1);
  let s = String(x);
  // JS: 1e-7 / 1e+21 ; Python: 1e-07 / 1e+21
  s = s.replace(/e([+-])(\d)$/, "e$10$2");
  return s;
}

/** str() of a Python int-or-float value (ints print bare). */
export const pyStr = (x, isFloat = false) => (isFloat ? floatRepr(x) : String(x));

/** Python round(x) (banker's rounding, returns int). */
export function pyRound(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Exact decimal expansion of a double, as [intDigits, fracDigits, negative]. */
function exactDecimal(x) {
  const neg = x < 0 || Object.is(x, -0);
  const s = Math.abs(x).toFixed(100).replace(/0+$/, "");
  const [a, b = ""] = s.split(".");
  return [a, b, neg];
}

/** Round to n decimals the way Python's round(x, n) / format(x, '.nf') do (half-even on the exact value). */
function roundDecimalString(x, n) {
  if (!Number.isFinite(x)) return null;
  const [a, b, neg] = exactDecimal(x);
  const frac = b.padEnd(n + 1, "0");
  let digits = (a + frac.slice(0, n)).split("").map(Number);
  const rest = frac.slice(n);
  const first = Number(rest[0] || 0);
  const tail = /[1-9]/.test(rest.slice(1));
  let up = first > 5 || (first === 5 && (tail || digits[digits.length - 1] % 2 === 1));
  if (up) {
    let k = digits.length - 1;
    while (k >= 0) {
      if (digits[k] === 9) {
        digits[k] = 0;
        k--;
      } else {
        digits[k]++;
        break;
      }
    }
    if (k < 0) digits.unshift(1);
  }
  const intLen = digits.length - n;
  const ip = digits.slice(0, intLen).join("").replace(/^0+(?=\d)/, "") || "0";
  const fp = digits.slice(intLen).join("");
  const isZero = !/[1-9]/.test(ip + fp);
  return { neg: neg && !isZero ? true : neg && isZero ? "zero" : false, ip, fp };
}

/** Python f"{x:.{n}f}". */
export function pyFixed(x, n) {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  const r = roundDecimalString(x, n);
  const body = n > 0 ? `${r.ip}.${r.fp}` : r.ip;
  return (r.neg ? "-" : "") + body; // Python keeps "-0.0" for negative zero results
}

/** Python round(x, n) for n >= 1 (returns a float). */
export function pyRoundN(x, n) {
  if (!Number.isFinite(x)) return x;
  return Number(pyFixed(x, n));
}

/** Python % (floored modulo). */
export const pymod = (a, b) => {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
};
/** Python min/max for two values (NaN-propagation identical to Python's comparisons). */
export const pymin = (...xs) => xs.reduce((a, b) => (b < a ? b : a));
export const pymax = (...xs) => xs.reduce((a, b) => (b > a ? b : a));

/** Python float(str): raises (throws) on anything Python would reject. */
export function pyFloat(tok) {
  const t = String(tok).trim().replace(/(\d)_(?=\d)/g, "$1");
  if (/^[+-]?(\d+\.?\d*(e[+-]?\d+)?|\.\d+(e[+-]?\d+)?)$/i.test(t)) return Number(t);
  if (/^[+-]?(inf|infinity)$/i.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
  if (/^[+-]?nan$/i.test(t)) return NaN;
  throw new RangeError(`could not convert string to float: '${tok}'`);
}

// ---------------------------------------------------------------- strings

const escRe = (chars) => chars.replace(/[\\\]^-]/g, "\\$&");
const WS = " \\t\\n\\r\\x0b\\x0c\\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
/** str.strip([chars]) */
export const strip = (s, chars) => rstrip(lstrip(s, chars), chars);
export const lstrip = (s, chars) => s.replace(new RegExp(`^[${chars == null ? WS : escRe(chars)}]+`), "");
export const rstrip = (s, chars) => s.replace(new RegExp(`[${chars == null ? WS : escRe(chars)}]+$`), "");
/** str.split() with no arguments. */
export const splitWs = (s) => s.split(new RegExp(`[${WS}]+`)).filter(Boolean);

const ASTRAL = /[\uD800-\uDFFF]/;
/** len() in code points. */
export const cpLen = (s) => (ASTRAL.test(s) ? Array.from(s).length : s.length);
/** s[a:b] by code points (negative indexes allowed, like Python). */
export function cpSlice(s, a, b) {
  if (!ASTRAL.test(s)) return s.slice(a, b);
  return Array.from(s).slice(a, b).join("");
}
/** f"{s:N}" / f"{s:<N}" : left-justify to N code points. */
export const ljust = (s, n) => s + " ".repeat(Math.max(0, n - cpLen(s)));
/** UTF-8 byte length (len(s.encode('utf-8'))). */
export const utf8Len = (s) => Buffer.byteLength(s, "utf8");
/** Count non-overlapping occurrences of a substring. */
export const count = (s, sub, start = 0, end = s.length) => {
  let c = 0;
  let i = s.indexOf(sub, start);
  while (i !== -1 && i + sub.length <= end) {
    c++;
    i = s.indexOf(sub, i + sub.length);
  }
  return c;
};
/** Python default string ordering (code points). */
export function cmp(a, b) {
  if (a === b) return 0;
  if (!ASTRAL.test(a) && !ASTRAL.test(b)) return a < b ? -1 : 1;
  const x = Array.from(a, (c) => c.codePointAt(0));
  const y = Array.from(b, (c) => c.codePointAt(0));
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}
/** Compare tuples (arrays) element-wise, like Python. */
export function cmpTuple(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (typeof x === "string" && typeof y === "string") return cmp(x, y);
    if (Array.isArray(x) && Array.isArray(y)) {
      const c = cmpTuple(x, y);
      if (c) return c;
      continue;
    }
    if (typeof x === "boolean" || typeof y === "boolean") return Number(x) - Number(y);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a.length - b.length;
}
/** sorted(items, key=fn) – stable, Python ordering. */
export const sortedBy = (items, fn) => [...items].sort((a, b) => cmpTuple(fn(a), fn(b)));
export const sorted = (items) => [...items].sort(cmp);

/** Pair key for (family, platform) tuples used as dict/set keys. */
export const pk = (f, p) => `${f}\u0000${p}`;
export const unpk = (k) => k.split("\u0000");

export class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** Write to stdout and exit once flushed (process.exit can truncate piped output). */
export function finish(code) {
  process.exitCode = code;
}
