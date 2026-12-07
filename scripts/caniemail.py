#!/usr/bin/env python3
"""Query the bundled caniemail.com support data (stdlib only).

Commands
  search <words...>              find features by name / keyword
  show <feature> [--history]     full support table + notes for one feature
  verdict <feature...>           one-line use / fallback / avoid verdict per feature
  tiers [--category C] [--tier T] list every feature grouped by verdict
  client <family[/platform]> [--status n|a|y|u]  what a given client does / doesn't support
  audit <file.html|->            scan an email's HTML/CSS and flag risky features
  clients                        list client families / platforms and their keys

Common option
  --clients LIST   which clients the verdict cares about. Comma list of families
                   (gmail,outlook) or family/platform (outlook/windows). Also: "key"
                   (default: the high-market-share clients) or "all".

A <feature> can be a slug (css-display-flex), a title (display:flex), a CSS property
(gap), an HTML tag (<video> or video), an at-rule (@media) or a pseudo-class (:hover).
"""
import argparse
import json
import os
import re
import sys
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(os.path.dirname(HERE), "data")
FEATURES = None
CLIENTS = None

# High-market-share clients that drive most "can I use this" decisions.
KEY_CLIENTS = [
    ("apple-mail", "ios"), ("apple-mail", "macos"),
    ("gmail", "desktop-webmail"), ("gmail", "ios"), ("gmail", "android"),
    ("outlook", "windows"), ("outlook", "outlook-com"), ("outlook", "macos"),
    ("outlook", "ios"), ("outlook", "android"),
    ("yahoo", "desktop-webmail"), ("yahoo", "ios"), ("yahoo", "android"),
    ("samsung-email", "android"),
]
CLASSIC_OUTLOOK = {("outlook", "windows"), ("outlook", "windows-mail")}

SHORT_FAMILY = {"apple-mail": "Apple Mail", "gmail": "Gmail", "outlook": "Outlook", "yahoo": "Yahoo",
                "samsung-email": "Samsung", "aol": "AOL", "thunderbird": "Thunderbird"}
SHORT_PLATFORM = {"desktop-webmail": "web", "mobile-webmail": "mobile web", "ios": "iOS", "android": "Android",
                  "macos": "macOS", "windows": "Windows", "windows-mail": "Windows Mail",
                  "outlook-com": "Outlook.com", "desktop-app": "desktop", "webmail": "web"}
CODE_WORD = {"y": "yes", "a": "partial", "n": "no", "u": "unknown"}

TIERS = [
    ("safe", "SAFE", "Supported in every client you target. Use freely."),
    ("partial", "USE, CHECK NOTES", "No outright failures, but partial support somewhere. Read the notes for the catch."),
    ("outlook", "NEEDS OUTLOOK FALLBACK", "Works everywhere except classic Outlook for Windows (Word engine). Use with an MSO/VML fallback or accept degradation there."),
    ("progressive", "PROGRESSIVE ENHANCEMENT ONLY", "Supported by most targets but fails in some. Only use if the email still works without it."),
    ("avoid", "AVOID", "Unsupported in many of the clients you target. Use the conventional alternative."),
    ("unknown", "UNKNOWN", "No test data for the clients you target."),
]
TIER_RANK = {t[0]: i for i, t in enumerate(TIERS)}


# --------------------------------------------------------------------------- data

def load():
    global FEATURES, CLIENTS
    if FEATURES is None:
        with open(os.path.join(DATA, "features.json"), encoding="utf-8") as f:
            FEATURES = json.load(f)
        with open(os.path.join(DATA, "clients.json"), encoding="utf-8") as f:
            CLIENTS = json.load(f)
    return FEATURES


def family_name(fam):
    return CLIENTS["nicenames"]["family"].get(fam, fam)


def platform_name(p):
    return CLIENTS["nicenames"]["platform"].get(p, p)


def label(fam, plat):
    if (fam, plat) == ("outlook", "outlook-com"):
        return "Outlook.com"
    if (fam, plat) == ("outlook", "windows"):
        return "Outlook Windows (classic)"
    return f"{SHORT_FAMILY.get(fam, family_name(fam))} {SHORT_PLATFORM.get(plat, platform_name(plat))}"


def parse_value(v):
    parts = str(v).split()
    code = parts[0] if parts else "u"
    notes = [p.lstrip("#") for p in parts[1:] if p.startswith("#")]
    return code, notes


def latest(feature, fam, plat):
    """Latest listed version for a client/platform -> (version, code, [note nums]) or None."""
    versions = feature["stats"].get(fam, {}).get(plat)
    if not versions:
        return None
    ver = list(versions)[-1]
    code, notes = parse_value(versions[ver])
    return ver, code, notes


def all_targets(feature):
    return [(fam, p) for fam, plats in feature["stats"].items() for p in plats]


def resolve_targets(spec):
    load()
    if not spec or spec == "key":
        return list(KEY_CLIENTS)
    if spec == "all":
        return None  # meaning: whatever each feature lists
    out = []
    for item in spec.split(","):
        item = item.strip()
        if not item:
            continue
        if item == "key":
            out += KEY_CLIENTS
        elif "/" in item:
            fam, plat = item.split("/", 1)
            out.append((fam, plat))
        else:
            fam = CLIENTS["families"].get(item)
            if not fam:
                raise SystemExit(f"unknown client family '{item}'. Run: caniemail.py clients")
            out += [(item, p) for p in fam["platforms"]]
    return out


# --------------------------------------------------------------------------- scoring

def estimated_support(feature):
    """caniemail.com 'estimated support': share of client/platforms by latest value."""
    counts = {"y": 0, "a": 0, "n": 0, "u": 0}
    for fam, plat in all_targets(feature):
        counts[latest(feature, fam, plat)[1]] = counts.get(latest(feature, fam, plat)[1], 0) + 1
    total = sum(counts.values()) or 1
    return {k: round(v * 100.0 / total, 1) for k, v in counts.items()}


def verdict(feature, targets=None):
    targets = targets if targets is not None else all_targets(feature)
    by = {"y": [], "a": [], "n": [], "u": []}
    for fam, plat in targets:
        lt = latest(feature, fam, plat)
        if lt is None:
            continue
        by.setdefault(lt[1], []).append((fam, plat, lt[0], lt[2]))
    known = len(by["y"]) + len(by["a"]) + len(by["n"])
    if known == 0:
        tier = "unknown"
    elif not by["n"] and not by["a"]:
        tier = "safe"
    elif not by["n"]:
        tier = "partial"
    elif all((f, p) in CLASSIC_OUTLOOK for f, p, _, _ in by["n"]):
        tier = "outlook"
    else:
        score = (len(by["y"]) + 0.5 * len(by["a"])) / known
        tier = "progressive" if score >= 0.6 else "avoid"
    return tier, by


def compress(entries, targets=None):
    """[(fam, plat, ver, notes)] -> 'Gmail (all), Outlook Windows #1'.

    A family collapses to "(all)" when every platform of it that is being targeted is listed."""
    load()
    fams = {}
    for fam, plat, _ver, notes in entries:
        fams.setdefault(fam, []).append((plat, notes))
    parts = []
    for fam, plats in fams.items():
        listed = {p for p, _ in plats}
        if targets:
            all_plats = {p for f, p in targets if f == fam}
        else:
            all_plats = set(CLIENTS["families"].get(fam, {}).get("platforms") or [])
        name = SHORT_FAMILY.get(fam, family_name(fam))
        note_s = "".join(sorted({f" #{n}" for _, ns in plats for n in ns}))
        if all_plats and all_plats <= listed and len(listed) > 1:
            parts.append(f"{name} (all){note_s}")
        else:
            parts.append(", ".join(label(fam, p) + "".join(f" #{n}" for n in ns) for p, ns in plats))
    return ", ".join(parts)


def verdict_line(feature, targets):
    tier, by = verdict(feature, targets)
    est = estimated_support(feature)
    bits = []
    if by["n"]:
        bits.append("NO: " + compress(by["n"], targets))
    if by["a"]:
        bits.append("PARTIAL: " + compress(by["a"], targets))
    detail = "; ".join(bits) if bits else "supported in all targeted clients"
    return tier, (f"[{dict((t[0], t[1]) for t in TIERS)[tier]}] {feature['title']} ({feature['slug']}) "
                  f"- caniemail est. {est['y']}% yes / {est['a']}% partial - {detail}")


# --------------------------------------------------------------------------- lookup

def _norm(s):
    return re.sub(r"\s+", " ", s.strip().lower())


def property_index():
    """Map CSS property / tag / attribute / at-rule names -> feature slug."""
    feats = load()
    idx = {}
    for slug, f in feats.items():
        t = _norm(f["title"])
        idx.setdefault(t, slug)
        idx.setdefault(slug, slug)
        base = re.sub(r" (property|shorthand|element|attribute|unit|image format|css property)$", "", t)
        idx.setdefault(base, slug)
        m = re.fullmatch(r"<(\w+)>( element)?", t)
        if m:
            idx.setdefault(m.group(1), slug)
        for part in re.split(r",\s*|\s*&\s*", base):
            if re.fullmatch(r"[a-z@:\-()]+", part):
                idx.setdefault(part, slug)
    extra = {
        "flex": "css-display-flex", "flexbox": "css-display-flex", "grid": "css-display-grid",
        "inline-flex": "css-display-flex", "inline-grid": "css-display-grid",
        "flex-direction": "css-flex-direction", "flex-wrap": "css-flex-wrap",
        "column-gap": "css-gap", "row-gap": "css-gap", "grid-gap": "css-gap",
        "left": "css-left-right-top-bottom", "right": "css-left-right-top-bottom",
        "top": "css-left-right-top-bottom", "bottom": "css-left-right-top-bottom",
        "dark mode": "css-at-media-prefers-color-scheme", "prefers-color-scheme": "css-at-media-prefers-color-scheme",
        "media queries": "css-at-media", "media query": "css-at-media",
        "web fonts": "css-at-font-face", "webfonts": "css-at-font-face", "custom fonts": "css-at-font-face",
        "css variables": "css-variables", "custom properties": "css-variables", "var()": "css-variables",
        "calc()": "css-unit-calc", "calc": "css-unit-calc", "rgb": "css-rgb", "rgba": "css-rgba",
        "ul": "html-lists", "ol": "html-lists", "li": "html-lists", "dl": "html-lists",
        "svg": "html-svg", "h1": "html-h1-h6", "img": "html-img", "image": "html-img",
        "anchor links": "html-anchor-links", "mailto": "html-mailto-links",
        "important": "css-important", "!important": "css-important",
        "column-count": "css-column-count", "columns": "css-column-layout-properties",
        "emoji": None,
    }
    for k, v in extra.items():
        if v:
            idx[k] = v
    for p in ["width", "height", "max-width", "max-height", "min-width", "min-height"]:
        idx[p] = "css-" + p
    for sem in ["article", "aside", "details", "figcaption", "figure", "footer", "header", "main",
                "mark", "nav", "section", "summary", "time"]:
        idx.setdefault(sem, "html-semantics")
    return idx


def search(query, limit=15):
    feats = load()
    q = _norm(query)
    words = [w for w in re.split(r"[\s,]+", q) if w]
    scored = []
    for slug, f in feats.items():
        title = _norm(f["title"])
        hay = " ".join([slug, title, " ".join(f.get("keywords") or []), f.get("description", "").lower()])
        s = 0
        if q in (slug, title):
            s += 100
        if q in title or q in slug:
            s += 30
        for w in words:
            if w in slug or w in title:
                s += 10
            elif w in hay:
                s += 3
        if s:
            scored.append((s, slug))
    scored.sort(key=lambda x: (-x[0], x[1]))
    return [slug for _, slug in scored[:limit]]


def resolve(name):
    feats = load()
    n = _norm(name)
    if n in feats:
        return n
    for pre in ("css-", "html-", "image-", "css-at-", "css-pseudo-class-", "css-pseudo-element-", "css-unit-"):
        cand = pre + n.strip("<>@:").replace(" ", "-")
        if cand in feats:
            return cand
    idx = property_index()
    for key in (n, n.strip("<>"), n.rstrip(";"), re.sub(r"\s*:\s*", ":", n)):
        if key in idx:
            return idx[key]
    if re.fullmatch(r"display\s*:\s*[\w-]+", n):
        val = n.split(":")[1].strip()
        if "css-display-" + val in feats:
            return "css-display-" + val
        return "css-display"
    hits = search(name, limit=5)
    if len(hits) == 1:
        return hits[0]
    raise LookupError(hits)


def get_feature(name):
    try:
        return FEATURES[resolve(name)]
    except LookupError as e:
        cands = e.args[0]
        msg = f"no exact match for '{name}'."
        if cands:
            msg += " Did you mean: " + ", ".join(f"{c} ({FEATURES[c]['title']})" for c in cands)
        raise SystemExit(msg)


# --------------------------------------------------------------------------- commands

def cmd_search(args):
    load()
    hits = search(" ".join(args.words), limit=args.limit)
    if not hits:
        print("no matches")
    for slug in hits:
        f = FEATURES[slug]
        tier, by = verdict(f, args.targets)
        print(f"{slug:42} {f['title'][:50]:50} [{tier}]")


def cmd_show(args):
    load()
    f = get_feature(" ".join(args.feature))
    est = estimated_support(f)
    tier, by = verdict(f, args.targets)
    tier_label, tier_desc = [(t[1], t[2]) for t in TIERS if t[0] == tier][0]
    print(f"# {f['title']}  ({f['slug']}, {f['category']})")
    if f.get("description"):
        print(f["description"])
    print(f"URL: {f['url']}   last tested: {f.get('last_test_date') or '?'}")
    print(f"caniemail estimated support: {est['y']}% yes, {est['a']}% partial, {est['n']}% no, {est['u']}% unknown")
    print(f"VERDICT for targeted clients: {tier_label} - {tier_desc}")
    print()
    print("## Support by client (latest tested version)")
    for fam, plats in sorted(f["stats"].items(), key=lambda kv: CLIENTS["families"].get(kv[0], {}).get("display_order", 99)):
        for plat, versions in plats.items():
            ver, code, notes = latest(f, fam, plat)
            note_s = "".join(f" #{n}" for n in notes)
            line = f"  {family_name(fam) + ' / ' + platform_name(plat):40} {CODE_WORD.get(code, code):8}{note_s:6} (v{ver})"
            if args.history and len(versions) > 1:
                hist = ", ".join(f"{v}:{c}" for v, c in versions.items())
                line += f"   history: {hist}"
            elif len({parse_value(v)[0] for v in versions.values()}) > 1:
                first_v, first_c = next(iter(versions.items()))
                line += f"   (was {CODE_WORD.get(parse_value(first_c)[0])} in v{first_v})"
            print(line)
    if f.get("notes"):
        print(f"\nGeneral note: {f['notes']}")
    if f.get("notes_by_num"):
        print("\n## Notes")
        for k, v in f["notes_by_num"].items():
            print(f"  #{k}: {v}")
    if f.get("body"):
        print("\n## Details\n" + f["body"])
    if f.get("links"):
        print("\n## Links")
        for k, v in f["links"].items():
            print(f"  - {k}: {v}")


def cmd_verdict(args):
    load()
    rows = []
    for name in args.features:
        f = get_feature(name)
        tier, line = verdict_line(f, args.targets)
        rows.append((TIER_RANK[tier], line, f))
    for _, line, f in sorted(rows, key=lambda r: r[0], reverse=True):
        print(line)
        if args.notes and f.get("notes_by_num"):
            for k, v in f["notes_by_num"].items():
                print(f"    #{k}: {v}")


def tier_groups(targets, category=None):
    load()
    groups = {t[0]: [] for t in TIERS}
    for slug, f in sorted(FEATURES.items()):
        if category and f["category"] != category:
            continue
        tier, by = verdict(f, targets)
        groups[tier].append((f, by))
    return groups


def cmd_tiers(args):
    targets = args.targets
    groups = tier_groups(args.targets, args.category)
    for key, name, desc in TIERS:
        if args.tier and key != args.tier:
            continue
        items = groups[key]
        if not items:
            continue
        print(f"\n== {name} ({len(items)}) - {desc}")
        for f, by in items:
            detail = []
            if by["n"]:
                detail.append("no: " + compress(by["n"], targets))
            if by["a"]:
                detail.append("partial: " + compress(by["a"], targets))
            print(f"  {f['title'][:45]:45} {f['slug']:40} {'; '.join(detail)}")


def render_tiers_markdown():
    load()
    targets = list(KEY_CLIENTS)
    out = ["# caniemail support tiers (generated)", "",
           "Generated by `scripts/build_data.py` from the caniemail data. Verdicts use the **key clients**: "
           + ", ".join(label(f, p) for f, p in targets) + ".",
           "Version used for each client = latest version tested. `#n` refers to that feature's notes "
           "(`caniemail.py show <slug>` to read them). Regenerate rather than hand-edit.", "",
           "Contents: " + " · ".join(f"[{name}](#{name.lower().replace(' ', '-').replace(',', '')})" for _, name, _ in TIERS), ""]
    for cat in [None]:
        groups = tier_groups(targets, cat)
        for key, name, desc in TIERS:
            items = groups[key]
            if not items:
                continue
            out += [f"## {name}", "", f"{desc} ({len(items)} features)", "",
                    "| Feature | Slug | Est. yes% | Fails (no) | Partial |", "|---|---|---|---|---|"]
            for f, by in sorted(items, key=lambda x: (x[0]["category"], x[0]["title"].lower())):
                est = estimated_support(f)
                title = f["title"].replace("|", "\\|")
                out.append(f"| {title} | `{f['slug']}` | {est['y']} | {compress(by['n'], targets) or '-'} | {compress(by['a'], targets) or '-'} |")
            out.append("")
    return "\n".join(out) + "\n"


def cmd_client(args):
    load()
    spec = args.client
    fam, _, plat = spec.partition("/")
    if fam not in CLIENTS["families"]:
        raise SystemExit(f"unknown client family '{fam}'. Run: caniemail.py clients")
    plats = [plat] if plat else CLIENTS["families"][fam]["platforms"]
    status = set(args.status.split(",")) if args.status else {"n", "a"}
    for p in plats:
        print(f"\n== {family_name(fam)} / {platform_name(p)} - features with status: {', '.join(CODE_WORD[s] for s in sorted(status))}")
        for slug, f in sorted(FEATURES.items(), key=lambda kv: (kv[1]["category"], kv[0])):
            if args.category and f["category"] != args.category:
                continue
            lt = latest(f, fam, p)
            if lt and lt[1] in status:
                notes = "; ".join(f"#{n} {f['notes_by_num'].get(n, '')}" for n in lt[2])
                print(f"  {CODE_WORD[lt[1]]:8} {f['title'][:45]:45} {slug:38} {notes[:160]}")


def cmd_clients(args):
    load()
    for fam, d in sorted(CLIENTS["families"].items(), key=lambda kv: (kv[1]["display_order"], kv[0])):
        print(f"{fam:16} {d['name']:22} platforms: {', '.join(d['platforms'])}")
    print("\nkey (default verdict targets): " + ", ".join(f"{f}/{p}" for f, p in KEY_CLIENTS))


# --------------------------------------------------------------------------- audit

class _Collector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tags, self.attrs, self.styles, self.inline, self.comments = [], [], [], [], []
        self.in_style = False
        self.decl = []

    def handle_decl(self, decl):
        self.decl.append(decl)

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))
        for k, v in attrs:
            self.attrs.append((tag, k, v or ""))
            if k == "style" and v:
                self.inline.append(v)
        if tag == "style":
            self.in_style = True

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag == "style":
            self.in_style = False

    def handle_endtag(self, tag):
        if tag == "style":
            self.in_style = False

    def handle_data(self, data):
        if self.in_style:
            self.styles.append(data)

    def handle_comment(self, data):
        self.comments.append(data)


TAG_MAP = {
    "ul": "html-lists", "ol": "html-lists", "dl": "html-lists", "h1": "html-h1-h6", "h2": "html-h1-h6",
    "h3": "html-h1-h6", "h4": "html-h1-h6", "h5": "html-h1-h6", "h6": "html-h1-h6",
    "map": "html-image-maps", "area": "html-image-maps", "svg": "html-svg", "s": None,
}
ATTR_MAP = {
    "align": "html-align", "valign": "html-valign", "background": "html-background",
    "cellpadding": "html-cellpadding", "cellspacing": "html-cellspacing", "dir": "html-dir",
    "lang": "html-lang", "hidden": "html-hidden", "required": "html-required", "role": "html-role",
    "target": "html-target", "loading": "html-loading-attribute", "srcset": "html-srcset",
    "sizes": "html-srcset", "popover": "html-popover", "inert": "css-inert-attribute",
    "command": "html-command-attribute", "commandfor": "html-command-attribute", "usemap": "html-image-maps",
    "aria-describedby": "html-aria-describedby", "aria-hidden": "html-aria-hidden",
    "aria-label": "html-aria-label", "aria-labelledby": "html-aria-labelledby", "aria-live": "html-aria-live",
}
UNIT_MAP = {"px": "css-unit-px", "em": "css-unit-em", "rem": "css-unit-rem", "%": "css-unit-percent",
            "pt": "css-unit-pt", "vh": "css-unit-vh", "vw": "css-unit-vw", "vmin": "css-unit-vmin",
            "vmax": "css-unit-vmax", "ch": "css-unit-ch", "ex": "css-unit-ex", "cm": "css-unit-cm",
            "mm": "css-unit-mm", "in": "css-unit-in", "pc": "css-unit-pc"}
FUNC_MAP = {"calc": "css-unit-calc", "rgb": "css-rgb", "rgba": "css-rgba", "clamp": "css-function-clamp",
            "min": "css-function-min", "max": "css-function-max", "light-dark": "css-function-light-dark",
            "linear-gradient": "css-linear-gradient", "radial-gradient": "css-radial-gradient",
            "conic-gradient": "css-conic-gradient", "lch": "css-modern-color", "oklch": "css-modern-color",
            "lab": "css-modern-color", "oklab": "css-modern-color", "var": "css-variables"}
IMG_EXT = {"png": "image-png", "jpg": "image-jpg", "jpeg": "image-jpg", "gif": "image-gif", "webp": "image-webp",
           "avif": "image-avif", "svg": "image-svg", "bmp": "image-bmp", "tif": "image-tiff", "tiff": "image-tiff",
           "ico": "image-ico", "heic": "image-heif", "heif": "image-heif", "apng": "image-apng", "mp4": "image-mp4"}
MEDIA_FEATURES = {"prefers-color-scheme": "css-at-media-prefers-color-scheme",
                  "prefers-reduced-motion": "css-at-media-prefers-reduced-motion",
                  "orientation": "css-at-media-orientation", "hover": "css-at-media-hover",
                  "any-hover": "css-at-media-hover", "-webkit-device-pixel-ratio": "css-at-media-device-pixel-ratio",
                  "-webkit-min-device-pixel-ratio": "css-at-media-device-pixel-ratio"}
PREFIX_MAP = [("margin-inline-start", "css-margin-inline-start-end"), ("margin-inline-end", "css-margin-inline-start-end"),
              ("margin-block-start", "css-margin-block-start-end"), ("margin-block-end", "css-margin-block-start-end"),
              ("margin-inline", "css-margin-inline-block"), ("margin-block", "css-margin-inline-block"),
              ("padding-inline-start", "css-padding-inline-start-end"), ("padding-inline-end", "css-padding-inline-start-end"),
              ("padding-block-start", "css-padding-block-start-end"), ("padding-block-end", "css-padding-block-start-end"),
              ("padding-inline", "css-padding-inline-block"), ("padding-block", "css-padding-inline-block"),
              ("border-inline", "css-border-inline-block"), ("border-block", "css-border-inline-block"),
              ("border-top-left-radius", "css-border-radius"), ("border-top-right-radius", "css-border-radius"),
              ("border-bottom-left-radius", "css-border-radius"), ("border-bottom-right-radius", "css-border-radius"),
              ("border-start", "css-border-radius-logical"), ("border-end", "css-border-radius-logical"),
              ("border-image", "css-border-image"), ("border-", "css-border"), ("margin-", "css-margin"),
              ("padding-", "css-padding"), ("grid-template", "css-grid-template"), ("scroll-snap", "css-scroll-snap"),
              ("animation", "css-animation"), ("transition", "css-transition"), ("column-", "css-column-layout-properties"),
              ("list-style", "css-list-style"), ("text-decoration", "css-text-decoration"), ("font-", None)]


def _strip_comments(css):
    return re.sub(r"/\*.*?\*/", " ", css, flags=re.S)


def audit_css(css, hits, where):
    feats = load()
    idx = property_index()

    def add(slug, ev):
        if slug and slug in feats:
            hits.setdefault(slug, set()).add(f"{where}: {ev}"[:90])

    if "/*" in css:
        add("css-comments", "/* */")
    css = _strip_comments(css)
    for m in re.finditer(r"@([\w-]+)", css):
        add("css-at-" + m.group(1).lower(), "@" + m.group(1))
    for m in re.finditer(r"@media[^{]*", css):
        for feat, slug in MEDIA_FEATURES.items():
            if re.search(r"\(\s*(min-|max-)?" + re.escape(feat) + r"\b", m.group(0)):
                add(slug, m.group(0).strip()[:60])
    if "!important" in css:
        add("css-important", "!important")
    # selectors: text before '{' that isn't an at-rule
    for m in re.finditer(r"([^{};]+)\{", css):
        sel = m.group(1).strip()
        if not sel or sel.startswith("@") or re.fullmatch(r"(from|to|\d+%)(\s*,\s*(from|to|\d+%))*", sel):
            continue
        for pm in re.finditer(r"(::?)([\w-]+)", sel):
            kind = "css-pseudo-element-" if pm.group(1) == "::" or pm.group(2) in ("before", "after", "first-letter", "first-line") else "css-pseudo-class-"
            add(kind + pm.group(2).lower(), sel[:50])
        if "[" in sel:
            add("css-selector-attribute", sel[:50])
        if re.search(r"\S\s*>\s*\S", sel):
            add("css-selector-child", sel[:50])
        if re.search(r"\S\s*\+\s*\S", sel):
            add("css-selector-adjacent-sibling", sel[:50])
        if re.search(r"\S\s*~\s*\S", sel):
            add("css-selector-general-sibling", sel[:50])
        if "*" in sel:
            add("css-selector-universal", sel[:50])
        if re.search(r"#[\w-]", sel):
            add("css-selector-id", sel[:50])
        if "," in sel:
            add("css-selector-grouping", sel[:50])
        if re.search(r"[\w\]\)][.#:\[][\w-]", sel.split(":")[0] if ":" in sel else sel):
            add("css-selector-chaining", sel[:50])
        if re.search(r"[\w\]\)]\s+[.#\w]", sel):
            add("css-selector-descendant", sel[:50])
        if "{" in m.group(0) and css.count("{") > css.count("}") + 1:
            pass
    # declarations
    for m in re.finditer(r"(?:^|[;{\s])(-{0,2}[a-zA-Z][\w-]*)\s*:\s*([^;{}]+)", css):
        prop, val = m.group(1).lower(), m.group(2).strip().lower()
        if prop.startswith("--"):
            add("css-variables", prop)
            continue
        if re.fullmatch(r"(hover|active|focus|checked|visited|link|before|after)", prop):
            continue  # selector fragment, not a declaration
        bare = re.sub(r"^-(webkit|moz|ms|o)-", "", prop)
        ev = f"{prop}: {val}"[:60]
        if bare == "display":
            add({"flex": "css-display-flex", "inline-flex": "css-display-flex", "grid": "css-display-grid",
                 "inline-grid": "css-display-grid", "none": "css-display-none"}.get(val.split()[0], "css-display"), ev)
            if val.split()[0] not in ("flex", "inline-flex", "grid", "inline-grid", "none"):
                add("css-display", ev)
        elif bare == "flex-direction" and "column" in val:
            add("css-flex-direction", ev)
        elif bare == "flex-wrap" and "wrap" in val:
            add("css-flex-wrap", ev)
        elif bare in idx and idx[bare].startswith("css-"):
            add(idx[bare], ev)
        else:
            for pre, slug in PREFIX_MAP:
                if bare.startswith(pre):
                    add(slug, ev)
                    break
        if "background" in bare and "url(" in val:
            add("css-background-image", ev)
        for fm in re.finditer(r"([a-z-]+)\(", val):
            add(FUNC_MAP.get(fm.group(1)), ev)
        for um in re.finditer(r"(?<![\w#.-])-?\d*\.?\d+(px|r?em|%|pt|vh|vw|vmin|vmax|ch|ex|cm|mm|in|pc)(?![\w-])", val):
            add(UNIT_MAP.get(um.group(1)), ev)
        for kw, slug in (("fit-content", "css-intrinsic-size"), ("min-content", "css-intrinsic-size"),
                         ("max-content", "css-intrinsic-size"), ("system-ui", "css-sytem-ui"),
                         ("ui-sans-serif", "css-sytem-ui"), ("ui-serif", "css-sytem-ui"), ("ui-monospace", "css-sytem-ui")):
            if kw in val:
                add(slug, ev)
        if re.search(r"\binitial\b", val):
            add("css-unit-initial", ev)


def audit(html):
    feats = load()
    idx = property_index()
    hits = {}

    def add(slug, ev):
        if slug and slug in feats:
            hits.setdefault(slug, set()).add(ev[:90])

    p = _Collector()
    p.feed(html)
    if any(d.lower().strip() == "doctype html" for d in p.decl):
        add("html-doctype", "<!DOCTYPE html>")
    real_comments = [c for c in p.comments if not re.match(r"\s*\[(if|endif)", c)]
    if real_comments:
        add("html-comments", "<!-- -->")
    if any(re.match(r"\s*\[if", c) for c in p.comments):
        hits.setdefault("_mso", set()).add("conditional comments present")
    for tag, attrs in p.tags:
        ev = f"<{tag}>"
        if tag in TAG_MAP:
            add(TAG_MAP[tag], ev)
        elif tag in idx and idx[tag].startswith("html-"):
            add(idx[tag], ev)
        if tag == "input":
            add("html-input-" + attrs.get("type", "text").lower(), f'<input type="{attrs.get("type", "text")}">')
        if tag == "button":
            add("html-button-" + attrs.get("type", "submit").lower(), f'<button type="{attrs.get("type", "submit")}">')
        if tag == "meta" and (attrs.get("name") or "").lower() in ("color-scheme", "supported-color-schemes"):
            add("html-meta-color-scheme", f'<meta name="{attrs.get("name")}">')
        if tag in ("a", "area"):
            href = (attrs.get("href") or "").strip()
            if href.startswith("#") and len(href) > 1:
                add("html-anchor-links", f'href="{href[:40]}"')
            if href.lower().startswith("mailto:"):
                add("html-mailto-links", "mailto:")
        if tag in ("img", "source", "td", "table", "div") or "src" in attrs:
            for key in ("src", "background", "srcset"):
                src = (attrs.get(key) or "").strip()
                if src.startswith("data:image"):
                    add("image-base64", f"{key}=data:image…")
                    mm = re.match(r"data:image/(\w+)", src)
                    if mm:
                        add(IMG_EXT.get(mm.group(1).lower()), f"data:image/{mm.group(1)}")
                for url in re.split(r",\s*", src):
                    mm = re.search(r"\.(\w{2,4})(\?|#|\s|$)", url.split()[0] if url.split() else "")
                    if mm and mm.group(1).lower() in IMG_EXT:
                        add(IMG_EXT[mm.group(1).lower()], f"{key}=…{url.split()[0][-40:]}")
    for tag, k, v in p.attrs:
        if k in ATTR_MAP:
            add(ATTR_MAP[k], f'{k}="{v[:20]}" on <{tag}>')
        elif k in ("width", "height") and tag not in ("svg", "rect", "circle", "path", "video"):
            add("html-" + k, f'{k}= on <{tag}>')
    for css in p.styles:
        audit_css(css, hits, "<style>")
    for css in p.inline:
        audit_css("x{" + css + "}", hits, "style=")
    for slug in list(hits):
        if slug.startswith("css-selector") and all(e.startswith("style=") for e in hits[slug]):
            del hits[slug]
    return hits


def cmd_audit(args):
    load()
    html = sys.stdin.read() if args.file == "-" else open(args.file, encoding="utf-8", errors="replace").read()
    hits = audit(html)
    mso = hits.pop("_mso", None)
    rows = []
    for slug, ev in hits.items():
        f = FEATURES[slug]
        tier, line = verdict_line(f, args.targets)
        rows.append((TIER_RANK[tier], tier, line, sorted(ev), f))
    rows.sort(key=lambda r: (-r[0], r[4]["title"]))
    counts = {}
    for r in rows:
        counts[r[1]] = counts.get(r[1], 0) + 1
    print(f"Detected {len(rows)} caniemail features. " + ", ".join(f"{n}: {counts[k]}" for k, n, _ in TIERS if k in counts))
    if mso:
        print("Note: MSO conditional comments found; code inside <!--[if mso]> is Outlook-only and is not audited.")
    shown_tiers = {"avoid", "progressive", "outlook", "partial", "unknown"} if not args.all else set(TIER_RANK)
    for rank, tier, line, ev, f in rows:
        if tier not in shown_tiers:
            continue
        print("\n" + line)
        print("    found: " + " | ".join(ev[:4]) + (" …" if len(ev) > 4 else ""))
        if args.notes and f.get("notes_by_num"):
            tier_, by = verdict(f, args.targets)
            used = {n for k in ("n", "a") for *_x, ns in by[k] for n in ns}
            for k, v in f["notes_by_num"].items():
                if k in used:
                    print(f"    #{k}: {v}")
    safe = [r[4]["title"] for r in rows if r[1] == "safe"]
    if safe and not args.all:
        print(f"\nSAFE ({len(safe)}): " + ", ".join(safe))


# --------------------------------------------------------------------------- main

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--clients", default="key", help="key (default) | all | comma list of family or family/platform")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("search"); s.add_argument("words", nargs="+"); s.add_argument("--limit", type=int, default=15)
    s.set_defaults(fn=cmd_search)
    s = sub.add_parser("show"); s.add_argument("feature", nargs="+"); s.add_argument("--history", action="store_true")
    s.set_defaults(fn=cmd_show)
    s = sub.add_parser("verdict"); s.add_argument("features", nargs="+"); s.add_argument("--notes", action="store_true")
    s.set_defaults(fn=cmd_verdict)
    s = sub.add_parser("tiers"); s.add_argument("--category", choices=["css", "html", "image", "others"])
    s.add_argument("--tier", choices=[t[0] for t in TIERS]); s.set_defaults(fn=cmd_tiers)
    s = sub.add_parser("client"); s.add_argument("client"); s.add_argument("--status", help="comma list of y,a,n,u (default n,a)")
    s.add_argument("--category", choices=["css", "html", "image", "others"]); s.set_defaults(fn=cmd_client)
    s = sub.add_parser("audit"); s.add_argument("file"); s.add_argument("--all", action="store_true", help="list safe features too")
    s.add_argument("--notes", action="store_true", help="print the notes behind partial/no results"); s.set_defaults(fn=cmd_audit)
    s = sub.add_parser("clients"); s.set_defaults(fn=cmd_clients)

    # allow --clients anywhere on the command line
    argv = list(sys.argv[1:] if argv is None else argv)
    clients = "key"
    if "--clients" in argv:
        i = argv.index("--clients")
        clients = argv[i + 1]
        del argv[i:i + 2]
    args = ap.parse_args(argv)
    args.targets = resolve_targets(clients)
    args.fn(args)


if __name__ == "__main__":
    main()
