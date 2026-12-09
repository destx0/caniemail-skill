"""Shared core for the caniemail skill scripts: data loading, client targeting,
support lookup, severity model and input loading (HTML or MJML). Stdlib only."""
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(HERE)
DATA = os.path.join(SKILL, "data")

_cache = {}


def utf8_stdio():
    """Use UTF-8 and plain \n line endings for stdio, as on Linux/macOS. On Windows, Python otherwise uses
    the legacy code page (cp1252 …) when output is piped, so characters such as '→' in notes raise
    UnicodeEncodeError the moment an agent captures the output, and it writes \r\n where Node writes \n."""
    for stream, kw in ((sys.stdin, {}), (sys.stdout, {"newline": "\n"}), (sys.stderr, {"newline": "\n"})):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace", **kw)
        except (AttributeError, ValueError, OSError):
            pass


utf8_stdio()


def _load(name):
    if name not in _cache:
        path = os.path.join(DATA, name)
        if not os.path.exists(path):
            _cache[name] = {} if name != "email-bugs.json" else []
        else:
            with open(path, encoding="utf-8") as f:
                _cache[name] = json.load(f)
    return _cache[name]


def features():
    return _load("features.json")


def clients():
    return _load("clients.json")


def quirks():
    return _load("quirks.json")


def fixes():
    return _load("fixes.json")


def email_bugs():
    return _load("email-bugs.json")


# --------------------------------------------------------------------------- clients

# Major clients: a failure here is an ERROR (it hits a large share of real inboxes).
MAJOR_CLIENTS = [
    ("apple-mail", "ios"), ("apple-mail", "macos"),
    ("gmail", "desktop-webmail"), ("gmail", "ios"), ("gmail", "android"),
    ("outlook", "windows"), ("outlook", "outlook-com"), ("outlook", "macos"),
    ("outlook", "ios"), ("outlook", "android"),
    ("yahoo", "desktop-webmail"), ("yahoo", "ios"), ("yahoo", "android"),
    ("samsung-email", "android"),
]
MAJOR = set(MAJOR_CLIENTS)
CLASSIC_OUTLOOK = {("outlook", "windows"), ("outlook", "windows-mail")}

# Friendly names agents/users type -> (family, platform-or-None)
ALIASES = {
    "gmail": [("gmail", None)], "google": [("gmail", None)],
    "gmail-web": [("gmail", "desktop-webmail")], "gmail-ios": [("gmail", "ios")],
    "gmail-android": [("gmail", "android")], "gmail-mobile-web": [("gmail", "mobile-webmail")],
    "outlook": [("outlook", None)], "microsoft": [("outlook", None)],
    "outlook-windows": [("outlook", "windows"), ("outlook", "windows-mail")],
    "outlook-classic": [("outlook", "windows"), ("outlook", "windows-mail")],
    "outlook-desktop": [("outlook", "windows"), ("outlook", "windows-mail")],
    "word": [("outlook", "windows"), ("outlook", "windows-mail")],
    "outlook.com": [("outlook", "outlook-com")], "outlook-com": [("outlook", "outlook-com")],
    "hotmail": [("outlook", "outlook-com")], "new-outlook": [("outlook", "outlook-com")],
    "office365": [("outlook", "outlook-com"), ("outlook", "windows")],
    "outlook-mac": [("outlook", "macos")], "outlook-ios": [("outlook", "ios")],
    "outlook-android": [("outlook", "android")],
    "apple": [("apple-mail", None)], "apple-mail": [("apple-mail", None)], "ios-mail": [("apple-mail", "ios")],
    "iphone": [("apple-mail", "ios")], "mac-mail": [("apple-mail", "macos")],
    "yahoo": [("yahoo", None)], "aol": [("aol", None)],
    "samsung": [("samsung-email", None)], "samsung-email": [("samsung-email", None)],
    "proton": [("protonmail", None)], "protonmail": [("protonmail", None)],
    "thunderbird": [("thunderbird", None)], "fastmail": [("fastmail", None)], "hey": [("hey", None)],
    "gmx": [("gmx", None)], "web.de": [("web-de", None)], "web-de": [("web-de", None)],
    "1and1": [("ionos-1and1", None)], "ionos": [("ionos-1and1", None)],
    "orange": [("orange", None)], "sfr": [("sfr", None)], "laposte": [("laposte", None)],
    "mail.ru": [("mail-ru", None)], "mail-ru": [("mail-ru", None)], "free": [("free-fr", None)],
    "t-online": [("t-online-de", None)], "wp": [("wp-pl", None)], "rainloop": [("rainloop", None)],
}

SHORT_FAMILY = {"apple-mail": "Apple Mail", "gmail": "Gmail", "outlook": "Outlook", "yahoo": "Yahoo",
                "samsung-email": "Samsung Email", "aol": "AOL", "thunderbird": "Thunderbird"}
SHORT_PLATFORM = {"desktop-webmail": "web", "mobile-webmail": "mobile web", "ios": "iOS", "android": "Android",
                  "macos": "macOS", "windows": "Windows", "windows-mail": "Windows Mail",
                  "outlook-com": "Outlook.com", "desktop-app": "desktop", "webmail": "web"}
CODE_WORD = {"y": "yes", "a": "partial", "n": "no", "u": "unknown"}


def family_name(fam):
    return clients().get("nicenames", {}).get("family", {}).get(fam, fam)


def platform_name(p):
    return clients().get("nicenames", {}).get("platform", {}).get(p, p)


def label(fam, plat):
    if (fam, plat) == ("outlook", "outlook-com"):
        return "Outlook.com / new Outlook"
    if (fam, plat) == ("outlook", "windows"):
        return "Outlook Windows (classic)"
    if (fam, plat) == ("outlook", "windows-mail"):
        return "Windows Mail"
    return f"{SHORT_FAMILY.get(fam, family_name(fam))} {SHORT_PLATFORM.get(plat, platform_name(plat))}"


def all_client_pairs():
    """Every (family, platform) that appears anywhere in the data."""
    pairs = set()
    for f in features().values():
        for fam, plats in f["stats"].items():
            for p in plats:
                pairs.add((fam, p))
    return sorted(pairs)


def resolve_clients(spec):
    """'all' (default) | 'major' | comma list of aliases, families or family/platform.
    Returns a list of (family, platform) pairs."""
    spec = (spec or "all").strip().lower()
    universe = all_client_pairs()
    if spec == "all":
        return universe
    out = []
    for item in [s.strip() for s in spec.split(",") if s.strip()]:
        if item in ("major", "key"):
            out += MAJOR_CLIENTS
            continue
        if "/" in item:
            fam, plat = item.split("/", 1)
            out.append((fam, plat))
            continue
        targets = ALIASES.get(item) or ([(item, None)] if any(f == item for f, _ in universe) else None)
        if not targets:
            raise SystemExit(f"unknown client '{item}'. Try: gmail, outlook, outlook-windows, outlook.com, "
                             f"apple-mail, yahoo, aol, samsung, or family/platform (run caniemail.py clients)")
        for fam, plat in targets:
            out += [(f, p) for f, p in universe if f == fam and (plat is None or p == plat)]
    seen, uniq = set(), []
    for t in out:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq


# --------------------------------------------------------------------------- support

def parse_value(v):
    parts = str(v).split()
    code = parts[0] if parts else "u"
    notes = [p.lstrip("#") for p in parts[1:] if p.startswith("#")]
    return code, notes


def latest(feature, fam, plat):
    """(version, code, [note nums]) for the latest tested version, or None if untested."""
    versions = feature["stats"].get(fam, {}).get(plat)
    if not versions:
        return None
    ver = list(versions)[-1]
    code, notes = parse_value(versions[ver])
    return ver, code, notes


def support_by_client(feature, targets):
    """{'y': [...], 'a': [...], 'n': [...], 'u': [...]} of (fam, plat, version, notes)."""
    by = {"y": [], "a": [], "n": [], "u": []}
    for fam, plat in targets:
        lt = latest(feature, fam, plat)
        if lt is not None:
            by.setdefault(lt[1], []).append((fam, plat, lt[0], lt[2]))
    return by


def estimated_support(feature):
    counts = {"y": 0, "a": 0, "n": 0, "u": 0}
    for fam, plats in feature["stats"].items():
        for plat in plats:
            code = latest(feature, fam, plat)[1]
            counts[code] = counts.get(code, 0) + 1
    total = sum(counts.values()) or 1
    return {k: round(v * 100.0 / total, 1) for k, v in counts.items()}


_DESTRUCTIVE = re.compile(r"(entire|whole)\b[^.]*?(`?style`? attribute|`?<style>`?|style tag|style block|\brule\b)", re.I)


def destructive_notes(feature):
    """Note numbers whose behaviour damages MORE than the feature itself
    (e.g. Gmail dropping the whole <style> block)."""
    return {k for k, v in (feature.get("notes_by_num") or {}).items() if _DESTRUCTIVE.search(v)}


def compress(entries, targets=None):
    fams = {}
    for fam, plat, _ver, notes in entries:
        fams.setdefault(fam, []).append((plat, notes))
    parts = []
    for fam, plats in fams.items():
        listed = {p for p, _ in plats}
        if targets:
            all_plats = {p for f, p in targets if f == fam}
        else:
            all_plats = set(clients().get("families", {}).get(fam, {}).get("platforms") or [])
        name = SHORT_FAMILY.get(fam, family_name(fam))
        note_s = "".join(sorted({f" #{n}" for _, ns in plats for n in ns}))
        if all_plats and all_plats <= listed and len(listed) > 1:
            parts.append(f"{name} (all){note_s}")
        else:
            parts.append(", ".join(label(fam, p) + "".join(f" #{n}" for n in ns) for p, ns in plats))
    return ", ".join(parts)


# --------------------------------------------------------------------------- tiers (lookup verdicts)

TIERS = [
    ("safe", "SAFE", "Supported in every targeted client. Use freely."),
    ("partial", "USE, CHECK NOTES", "Nothing fails outright, but partial support somewhere. Read the notes."),
    ("outlook", "NEEDS OUTLOOK FALLBACK", "Fails only in classic Outlook for Windows (Word engine). Use with an MSO/VML fallback."),
    ("minor", "FAILS IN MINOR CLIENTS", "Major clients are fine; some smaller clients fail. Fine with a graceful fallback."),
    ("progressive", "PROGRESSIVE ENHANCEMENT ONLY", "Fails in some major clients. Only if the email still works without it."),
    ("avoid", "AVOID", "Fails in many major clients. Use the conventional alternative."),
    ("unknown", "UNKNOWN", "No test data for the targeted clients."),
]
TIER_RANK = {t[0]: i for i, t in enumerate(TIERS)}
TIER_LABEL = {t[0]: t[1] for t in TIERS}
TIER_DESC = {t[0]: t[2] for t in TIERS}


def tier(feature, targets):
    by = support_by_client(feature, targets)
    known = len(by["y"]) + len(by["a"]) + len(by["n"])
    if known == 0:
        return "unknown", by
    if not by["n"]:
        return ("safe" if not by["a"] else "partial"), by
    major_fail = [(f, p) for f, p, *_ in by["n"] if (f, p) in MAJOR]
    if not major_fail:
        return "minor", by
    if all(fp in CLASSIC_OUTLOOK for fp in major_fail):
        return "outlook", by
    major_ok = sum(1 for k in "ya" for e in by[k] if (e[0], e[1]) in MAJOR)
    score = major_ok / max(major_ok + len(major_fail), 1)
    return ("progressive" if score >= 0.6 else "avoid"), by


# --------------------------------------------------------------------------- feature lookup

def _norm(s):
    return re.sub(r"\s+", " ", s.strip().lower())


_INDEX = None


def name_index():
    global _INDEX
    if _INDEX is not None:
        return _INDEX
    idx = {}
    for slug, f in features().items():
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
        "column-gap": "css-gap", "row-gap": "css-gap", "grid-gap": "css-gap",
        "left": "css-left-right-top-bottom", "right": "css-left-right-top-bottom",
        "top": "css-left-right-top-bottom", "bottom": "css-left-right-top-bottom",
        "dark mode": "css-at-media-prefers-color-scheme", "prefers-color-scheme": "css-at-media-prefers-color-scheme",
        "media queries": "css-at-media", "media query": "css-at-media", "responsive": "css-at-media",
        "web fonts": "css-at-font-face", "webfonts": "css-at-font-face", "custom fonts": "css-at-font-face",
        "google fonts": "css-at-font-face",
        "css variables": "css-variables", "custom properties": "css-variables", "var()": "css-variables",
        "calc()": "css-unit-calc", "calc": "css-unit-calc", "rgb": "css-rgb", "rgba": "css-rgba",
        "ul": "html-lists", "ol": "html-lists", "li": "html-lists", "dl": "html-lists",
        "svg": "html-svg", "h1": "html-h1-h6", "img": "html-img", "image": "html-img",
        "anchor links": "html-anchor-links", "mailto": "html-mailto-links",
        "important": "css-important", "!important": "css-important",
        "columns": "css-column-layout-properties", "amp4email": "amp",
    }
    idx.update(extra)
    for p in ["width", "height", "max-width", "max-height", "min-width", "min-height"]:
        idx[p] = "css-" + p
    for sem in ["article", "aside", "details", "figcaption", "figure", "footer", "header", "main",
                "mark", "nav", "section", "summary", "time"]:
        idx.setdefault(sem, "html-semantics")
    _INDEX = idx
    return idx


def search(query, limit=15):
    q = _norm(query)
    words = [w for w in re.split(r"[\s,]+", q) if w]
    scored = []
    for slug, f in features().items():
        title = _norm(f["title"])
        hay = " ".join([slug, title, " ".join(f.get("keywords") or []), " ".join(f.get("tags") or []),
                        (f.get("description") or "").lower()])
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


def resolve_feature(name):
    feats = features()
    n = _norm(name)
    if n in feats:
        return n
    for pre in ("css-", "html-", "image-", "css-at-", "css-pseudo-class-", "css-pseudo-element-", "css-unit-"):
        cand = pre + n.strip("<>@:").replace(" ", "-")
        if cand in feats:
            return cand
    idx = name_index()
    for key in (n, n.strip("<>"), n.rstrip(";"), re.sub(r"\s*:\s*", ":", n)):
        if key in idx:
            return idx[key]
    if re.fullmatch(r"display\s*:\s*[\w-]+", n):
        val = n.split(":")[1].strip()
        return "css-display-" + val if "css-display-" + val in feats else "css-display"
    hits = search(name, limit=5)
    if len(hits) == 1:
        return hits[0]
    raise LookupError(hits)


def get_feature(name):
    try:
        return features()[resolve_feature(name)]
    except LookupError as e:
        cands = e.args[0]
        msg = f"no exact match for '{name}'."
        if cands:
            msg += " Did you mean: " + ", ".join(f"{c} ({features()[c]['title']})" for c in cands)
        raise SystemExit(msg)


# --------------------------------------------------------------------------- input

def load_input(path):
    """Return (html, meta). Reads '-' from stdin. .mjml files are compiled with the
    MJML CLI (local `mjml`, else `npx --yes mjml`)."""
    if path == "-":
        src = sys.stdin.read()
        is_mjml = src.lstrip().startswith("<mjml")
    else:
        with open(path, encoding="utf-8", errors="replace") as f:
            src = f.read()
        is_mjml = path.lower().endswith(".mjml") or src.lstrip().startswith("<mjml")
    if not is_mjml:
        return src, {"source": "html", "mjml": None}
    return compile_mjml(src), {"source": "mjml", "mjml": src}


def compile_mjml(src):
    # Use the resolved path: on Windows these are mjml.cmd / npx.cmd, which CreateProcess
    # can't find from the bare name.
    cmd = None
    if shutil.which("mjml"):
        cmd = [shutil.which("mjml"), "-i", "-s"]
    elif shutil.which("npx"):
        cmd = [shutil.which("npx"), "--yes", "mjml", "-i", "-s"]
    if not cmd:
        raise SystemExit("MJML input needs the MJML CLI: npm i -g mjml (or have npx available).")
    try:
        r = subprocess.run(cmd, input=src, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    except subprocess.TimeoutExpired:
        raise SystemExit("mjml compile timed out")
    if r.returncode != 0 or not r.stdout.strip():
        raise SystemExit("mjml compile failed:\n" + (r.stderr or r.stdout)[-2000:])
    return r.stdout
