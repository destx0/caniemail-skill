"""CSS colour function -> hex conversion (rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch). Stdlib only."""
import math
import re

FUNC = re.compile(r"\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)", re.I)


def _num(tok, pct_scale=1.0):
    tok = tok.strip()
    if tok.lower() == "none":
        return 0.0
    if tok.endswith("%"):
        return float(tok[:-1]) / 100.0 * pct_scale
    return float(tok)


def _hue(tok):
    tok = tok.strip().lower()
    if tok == "none":
        return 0.0
    for unit, f in (("deg", 1), ("grad", 0.9), ("rad", 180 / math.pi), ("turn", 360)):
        if tok.endswith(unit):
            return float(tok[:-len(unit)]) * f
    return float(tok)


def _split(args):
    """-> (components list, alpha str or None, whitespace_syntax bool)"""
    args = args.strip()
    alpha = None
    ws = "," not in args
    if "/" in args:
        args, alpha = args.split("/", 1)
        alpha = alpha.strip()
    parts = [p for p in re.split(r"[\s,]+", args.strip()) if p]
    if not ws and alpha is None and len(parts) == 4:
        alpha = parts.pop()
    return parts, alpha, ws


def _srgb_from_linear(c):
    c = max(0.0, min(1.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def _oklab_to_rgb(L, a, b):
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    return [_srgb_from_linear(x) * 255 for x in (r, g, bb)]


def _lab_to_rgb(L, a, b):
    # CIE Lab (D50) -> XYZ D50 -> Bradford -> XYZ D65 -> linear sRGB
    fy = (L + 16) / 116
    fx = fy + a / 500
    fz = fy - b / 200
    e, k = 216 / 24389, 24389 / 27
    xr = fx ** 3 if fx ** 3 > e else (116 * fx - 16) / k
    yr = ((L + 16) / 116) ** 3 if L > k * e else L / k
    zr = fz ** 3 if fz ** 3 > e else (116 * fz - 16) / k
    X, Y, Z = xr * 0.96422, yr * 1.0, zr * 0.82521
    X2 = 0.9554734527042182 * X - 0.023098536874261423 * Y + 0.0632593086610217 * Z
    Y2 = -0.028369706963208136 * X + 1.0099954580058226 * Y + 0.021041398966943008 * Z
    Z2 = 0.012314001688319899 * X - 0.020507696433477912 * Y + 1.3303659366080753 * Z
    r = 3.2409699419045226 * X2 - 1.537383177570094 * Y2 - 0.4986107602930034 * Z2
    g = -0.9692436362808796 * X2 + 1.8759675015077202 * Y2 + 0.04155505740717559 * Z2
    bb = 0.05563007969699366 * X2 - 0.20397695888897652 * Y2 + 1.0569715142428786 * Z2
    return [_srgb_from_linear(x) * 255 for x in (r, g, bb)]


def _hsl_to_rgb(h, s, l):
    h = (h % 360) / 360.0

    def f(n):
        k = (n + h * 12) % 12
        a = s * min(l, 1 - l)
        return l - a * max(-1, min(k - 3, 9 - k, 1))
    return [f(0) * 255, f(8) * 255, f(4) * 255]


def parse(name, args):
    """-> (r, g, b, alpha, whitespace_syntax) with r/g/b 0..255 floats, or None."""
    name = name.lower()
    try:
        parts, alpha, ws = _split(args)
        a = 1.0 if alpha is None else _num(alpha)
        if name in ("rgb", "rgba") and len(parts) == 3:
            rgb = [_num(p, 255) for p in parts]
        elif name in ("hsl", "hsla") and len(parts) == 3:
            rgb = _hsl_to_rgb(_hue(parts[0]), _num(parts[1]) if parts[1].endswith("%") else float(parts[1]) / 100,
                              _num(parts[2]) if parts[2].endswith("%") else float(parts[2]) / 100)
        elif name == "hwb" and len(parts) == 3:
            w, bl = _num(parts[1]), _num(parts[2])
            if w + bl >= 1:
                g = w / (w + bl) * 255
                rgb = [g, g, g]
            else:
                rgb = [c * (1 - w - bl) + w * 255 for c in _hsl_to_rgb(_hue(parts[0]), 1, 0.5)]
        elif name == "oklab" and len(parts) == 3:
            rgb = _oklab_to_rgb(_num(parts[0]), _num(parts[1], 0.4), _num(parts[2], 0.4))
        elif name == "oklch" and len(parts) == 3:
            L, C, h = _num(parts[0]), _num(parts[1], 0.4), math.radians(_hue(parts[2]))
            rgb = _oklab_to_rgb(L, C * math.cos(h), C * math.sin(h))
        elif name == "lab" and len(parts) == 3:
            rgb = _lab_to_rgb(_num(parts[0], 100), _num(parts[1], 125), _num(parts[2], 125))
        elif name == "lch" and len(parts) == 3:
            L, C, h = _num(parts[0], 100), _num(parts[1], 150), math.radians(_hue(parts[2]))
            rgb = _lab_to_rgb(L, C * math.cos(h), C * math.sin(h))
        else:
            return None
    except (ValueError, ZeroDivisionError):
        return None
    rgb = [max(0, min(255, c)) for c in rgb]
    return rgb[0], rgb[1], rgb[2], max(0.0, min(1.0, a)), ws


def to_hex(r, g, b):
    return "#{:02x}{:02x}{:02x}".format(round(r), round(g), round(b))


def blend_white(r, g, b, a):
    return [a * c + (1 - a) * 255 for c in (r, g, b)]


def legacy_rgba(r, g, b, a):
    a_s = ("%.3f" % a).rstrip("0").rstrip(".")
    return f"rgba({round(r)},{round(g)},{round(b)},{a_s})"
