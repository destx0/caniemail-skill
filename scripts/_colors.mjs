// CSS colour function -> hex conversion (rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch).
// Node port of _colors.py. No dependencies.
import { pyFloat, pyFixed, pyRound, pymax, pymin, pymod, rstrip } from "./_py.mjs";

export const FUNC_SRC = String.raw`\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)`;
export const FUNC = () => new RegExp(FUNC_SRC, "gi");
export const hasFunc = (s) => new RegExp(FUNC_SRC, "i").test(s);

function num(tok, pctScale = 1.0) {
  tok = tok.trim();
  if (tok.toLowerCase() === "none") return 0.0;
  if (tok.endsWith("%")) return (pyFloat(tok.slice(0, -1)) / 100.0) * pctScale;
  return pyFloat(tok);
}

function hue(tok) {
  tok = tok.trim().toLowerCase();
  if (tok === "none") return 0.0;
  for (const [unit, f] of [["deg", 1], ["grad", 0.9], ["rad", 180 / Math.PI], ["turn", 360]]) {
    if (tok.endsWith(unit)) return pyFloat(tok.slice(0, -unit.length)) * f;
  }
  return pyFloat(tok);
}

function split(args) {
  args = args.trim();
  let alpha = null;
  const ws = !args.includes(",");
  const slash = args.indexOf("/");
  if (slash !== -1) {
    alpha = args.slice(slash + 1).trim();
    args = args.slice(0, slash);
  }
  const parts = args.trim().split(/[\s,]+/).filter(Boolean);
  if (!ws && alpha === null && parts.length === 4) alpha = parts.pop();
  return [parts, alpha, ws];
}

function srgbFromLinear(c) {
  c = pymax(0.0, pymin(1.0, c));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function oklabToRgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [r, g, bb].map((x) => srgbFromLinear(x) * 255);
}

function labToRgb(L, a, b) {
  // CIE Lab (D50) -> XYZ D50 -> Bradford -> XYZ D65 -> linear sRGB
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const e = 216 / 24389;
  const k = 24389 / 27;
  const xr = fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k;
  const yr = L > k * e ? ((L + 16) / 116) ** 3 : L / k;
  const zr = fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k;
  const X = xr * 0.96422;
  const Y = yr * 1.0;
  const Z = zr * 0.82521;
  const X2 = 0.9554734527042182 * X - 0.023098536874261423 * Y + 0.0632593086610217 * Z;
  const Y2 = -0.028369706963208136 * X + 1.0099954580058226 * Y + 0.021041398966943008 * Z;
  const Z2 = 0.012314001688319899 * X - 0.020507696433477912 * Y + 1.3303659366080753 * Z;
  const r = 3.2409699419045226 * X2 - 1.537383177570094 * Y2 - 0.4986107602930034 * Z2;
  const g = -0.9692436362808796 * X2 + 1.8759675015077202 * Y2 + 0.04155505740717559 * Z2;
  const bb = 0.05563007969699366 * X2 - 0.20397695888897652 * Y2 + 1.0569715142428786 * Z2;
  return [r, g, bb].map((x) => srgbFromLinear(x) * 255);
}

function hslToRgb(h, s, l) {
  h = pymod(h, 360) / 360.0;
  const f = (n) => {
    const k = pymod(n + h * 12, 12);
    const a = s * pymin(l, 1 - l);
    return l - a * pymax(-1, pymin(k - 3, 9 - k, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** -> [r, g, b, alpha, whitespaceSyntax] with r/g/b 0..255 floats, or null. */
export function parse(name, args) {
  name = name.toLowerCase();
  let rgb;
  let a;
  let ws;
  try {
    const [parts, alpha, w] = split(args);
    ws = w;
    a = alpha === null ? 1.0 : num(alpha);
    const pct = (p) => (p.endsWith("%") ? num(p) : pyFloat(p) / 100);
    if ((name === "rgb" || name === "rgba") && parts.length === 3) {
      rgb = parts.map((p) => num(p, 255));
    } else if ((name === "hsl" || name === "hsla") && parts.length === 3) {
      rgb = hslToRgb(hue(parts[0]), pct(parts[1]), pct(parts[2]));
    } else if (name === "hwb" && parts.length === 3) {
      const wv = num(parts[1]);
      const bl = num(parts[2]);
      if (wv + bl >= 1) {
        if (wv + bl === 0) return null; // ZeroDivisionError in Python
        const g = (wv / (wv + bl)) * 255;
        rgb = [g, g, g];
      } else {
        rgb = hslToRgb(hue(parts[0]), 1, 0.5).map((c) => c * (1 - wv - bl) + wv * 255);
      }
    } else if (name === "oklab" && parts.length === 3) {
      rgb = oklabToRgb(num(parts[0]), num(parts[1], 0.4), num(parts[2], 0.4));
    } else if (name === "oklch" && parts.length === 3) {
      const L = num(parts[0]);
      const C = num(parts[1], 0.4);
      const h = (hue(parts[2]) * Math.PI) / 180;
      rgb = oklabToRgb(L, C * Math.cos(h), C * Math.sin(h));
    } else if (name === "lab" && parts.length === 3) {
      rgb = labToRgb(num(parts[0], 100), num(parts[1], 125), num(parts[2], 125));
    } else if (name === "lch" && parts.length === 3) {
      const L = num(parts[0], 100);
      const C = num(parts[1], 150);
      const h = (hue(parts[2]) * Math.PI) / 180;
      rgb = labToRgb(L, C * Math.cos(h), C * Math.sin(h));
    } else {
      return null;
    }
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
  rgb = rgb.map((c) => pymax(0, pymin(255, c)));
  return [rgb[0], rgb[1], rgb[2], pymax(0.0, pymin(1.0, a)), ws];
}

const hex2 = (x) => pyRound(x).toString(16).padStart(2, "0");
export const toHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

export const blendWhite = (r, g, b, a) => [r, g, b].map((c) => a * c + (1 - a) * 255);

export function legacyRgba(r, g, b, a) {
  const aS = rstrip(rstrip(pyFixed(a, 3), "0"), ".");
  return `rgba(${pyRound(r)},${pyRound(g)},${pyRound(b)},${aS})`;
}
