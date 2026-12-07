"""Client quirk rules: problems that aren't a single caniemail feature but reliably
break or degrade emails in specific clients. Each rule declares which clients it
affects so `diagnose.py --client gmail` only shows the relevant ones.

Sources: caniemail notes (cited by slug), hteumeuleu/email-bugs, and long-standing
email-development practice (marked source="practice")."""
import re

import _core as core
from _analyze import SYSTEM_FONTS, GENERIC_FONTS
from _doc import parse_css

MOBILE = [("apple-mail", "ios"), ("gmail", "ios"), ("gmail", "android"), ("outlook", "ios"),
          ("outlook", "android"), ("yahoo", "ios"), ("yahoo", "android"), ("samsung-email", "android")]
GMAIL = [("gmail", p) for p in ("desktop-webmail", "ios", "android", "mobile-webmail")]
OUTLOOK_WIN = [("outlook", "windows"), ("outlook", "windows-mail")]
ALL = None  # every targeted client

RULES = []


def rule(id, title, clients, source="practice"):
    def deco(fn):
        RULES.append({"id": id, "title": title, "clients": clients, "fn": fn, "source": source})
        return fn
    return deco


def _absolute_ok(u):
    u = u.strip()
    return (not u or re.match(r"(https?:|mailto:|tel:|sms:|cid:|data:|#|//)", u, re.I)
            or re.search(r"\{\{|\{%|\*\||%%|\[\[|\$\{|<%|\{\$|@\{", u))


def _first_font(stack):
    fonts = [f.strip().strip("'\"").lower() for f in stack.split(",") if f.strip()]
    return fonts


# --------------------------------------------------------------------------- rules

@rule("gmail-clipping", "Email over 102 KB gets clipped by Gmail", GMAIL, "practice")
def r_clip(det, ctx):
    size = len(det.html.encode("utf-8"))
    if size > 102 * 1024:
        return "error", f"HTML is {size / 1024:.1f} KB. Gmail shows '[Message clipped]' above ~102 KB and hides the rest (incl. unsubscribe link and tracking pixel).", []
    if size > 90 * 1024:
        return "warning", f"HTML is {size / 1024:.1f} KB, close to Gmail's ~102 KB clipping limit. ESP link tracking usually adds more.", []


@rule("gmail-style-16kb", "<style> block over 16 KB is dropped by Gmail", GMAIL, "caniemail:html-style#6")
def r_style_size(det, ctx):
    big = [s for s in det.doc.styles if len(s["text"].encode("utf-8")) > 16 * 1024]
    if big:
        return "error", "Gmail limits a <style> element to 16 KB; larger blocks are ignored. Split it, purge unused CSS, or inline.", \
            [{"line": s["line"], "snippet": f"<style> {len(s['text'])/1024:.1f} KB"} for s in big]


@rule("style-in-body", "<style> inside <body>", GMAIL, "caniemail:html-style#1")
def r_style_body(det, ctx):
    bad = [s for s in det.doc.styles if s["node"].inside("body")]
    if bad:
        return "warning", "Gmail ignores <style> elements inside <body>. Move them into <head>.", \
            [{"line": s["line"], "snippet": "<style> in <body>"} for s in bad]


@rule("gmail-non-google-accounts", "Styling depends on <style> classes (lost in Gmail apps with non-Google accounts)",
      [("gmail", "ios"), ("gmail", "android"), ("samsung-email", "android")], "caniemail:html-style#2")
def r_ganga(det, ctx):
    class_rules = {}
    for s in det.doc.styles:
        for r in parse_css(s["text"], s["offset"], s["line"]):
            if r.kind == "style" and not r.parents and r.decls:
                for cls in re.findall(r"\.([\w-]+)", r.selector):
                    class_rules[cls] = r.line
    hits = []
    for n in det.doc.nodes:
        cls = n.classes() & set(class_rules)
        if cls and not n.get("style"):
            hits.append({"line": n.line, "snippet": f"<{n.tag} class=\"{' '.join(sorted(cls))}\"> has no inline style"})
    if hits:
        return "warning", (f"{len(hits)} element(s) are styled only through <style> class rules. Gmail apps showing "
                           "non-Google accounts (Outlook.com/Yahoo/IMAP) drop <style>, as do some webmails. "
                           "Inline critical styles: run autofix.py --inline."), hits[:10]


@rule("relative-url", "Relative URL (images/links will not load)", ALL)
def r_relative(det, ctx):
    hits = []
    for n in det.doc.nodes:
        for attr in ("src", "href", "background", "poster"):
            v = n.get(attr)
            if v is not None and attr == "href" and n.tag in ("base", "link"):
                continue
            if v is not None and not _absolute_ok(v):
                hits.append({"line": n.line, "snippet": f'<{n.tag} {attr}="{v[:60]}">'})
    for d, tag, where, _ in det.css_decls:
        for m in re.finditer(r"url\(\s*['\"]?([^'\")]+)", d.value):
            if not _absolute_ok(m.group(1)):
                hits.append({"line": d.line, "snippet": f"url({m.group(1)[:60]})"})
    if hits:
        return "error", "Email has no base URL: every image, background and link must be an absolute https:// URL.", hits[:15]


@rule("img-missing-width", "<img> without a width attribute", OUTLOOK_WIN)
def r_img_width(det, ctx):
    hits = [{"line": n.line, "snippet": f'<img src="…{(n.get("src") or "")[-40:]}">'}
            for n in det.doc.find("img") if not n.has("width")]
    if hits:
        return "warning", ("Classic Outlook ignores CSS width on <img> (caniemail css-width#1) and renders images at their "
                           "file size, which blows out layouts for 2x/retina images. Add a numeric width attribute "
                           "(e.g. width=\"600\") plus style=\"width:100%;max-width:600px;height:auto\" for responsiveness."), hits[:15]


@rule("img-missing-alt", "<img> without alt text", ALL)
def r_img_alt(det, ctx):
    hits = [{"line": n.line, "snippet": f'<img src="…{(n.get("src") or "")[-40:]}">'}
            for n in det.doc.find("img") if not n.has("alt")]
    if hits:
        return "warning", ("Images are blocked by default in classic Outlook, many corporate setups and when users disable "
                           "images. Missing alt shows an empty box or the file name. Add alt=\"…\" (alt=\"\" for spacers)."), hits[:15]


@rule("bg-image-no-color", "Background image without a fallback background colour", ALL)
def r_bg_fallback(det, ctx):
    hits = []
    for n in det.doc.nodes:
        style = (n.get("style") or "").lower()
        has_img = "url(" in style or n.has("background")
        if has_img and "background-color" not in style and not n.has("bgcolor") and \
                not re.search(r"background\s*:[^;]*#[0-9a-f]{3,8}", style):
            hits.append({"line": n.line, "snippet": f"<{n.tag}> background image, no bgcolor"})
    if hits:
        return "warning", ("When images are blocked or the background image is unsupported (classic Outlook without VML, "
                           "some Gmail/Yahoo cases), text over it may become unreadable. Add bgcolor=\"#xxxxxx\" and "
                           "background-color with a colour close to the image."), hits[:10]


@rule("vml-namespace", "VML used without xmlns:v / xmlns:o on <html>", OUTLOOK_WIN)
def r_vml_ns(det, ctx):
    mso = det.doc.mso_text()
    if re.search(r"<v:\w", mso):
        html_nodes = det.doc.find("html")
        attrs = dict(html_nodes[0].attrs) if html_nodes else {}
        missing = [x for x in ("xmlns:v", "xmlns:o") if x not in attrs]
        if missing:
            return "error", ("VML shapes (buttons/backgrounds) do not render in classic Outlook unless <html> declares "
                             'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office". '
                             f"Missing: {', '.join(missing)}."), [{"line": 1, "snippet": "<html …>"}]


@rule("outlook-dpi-scaling", "No Office PixelsPerInch setting (120 DPI scaling)", OUTLOOK_WIN)
def r_dpi(det, ctx):
    if not re.search(r"PixelsPerInch", det.doc.mso_text(), re.I) and det.doc.find("table"):
        return "warning", ("On Windows with 120/144 DPI display scaling, classic Outlook rescales some widths but not others "
                           "(images vs. tables), breaking layouts. Add in <head>: <!--[if mso]><noscript><xml>"
                           "<o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch>"
                           "</o:OfficeDocumentSettings></xml></noscript><![endif]--> and use xmlns:o on <html>."), []


@rule("meta-charset", "No charset declaration", ALL)
def r_charset(det, ctx):
    ok = any((n.get("charset") is not None) or "charset" in (n.get("content") or "").lower() for n in det.doc.find("meta"))
    if not ok:
        return "warning", ('Declare the encoding: <meta http-equiv="Content-Type" content="text/html; charset=UTF-8"> '
                           "(some clients garble non-ASCII characters, quotes and emoji otherwise)."), []


@rule("meta-viewport", "No viewport meta tag", MOBILE)
def r_viewport(det, ctx):
    if not any((n.get("name") or "").lower() == "viewport" for n in det.doc.find("meta")):
        return "warning", ('Add <meta name="viewport" content="width=device-width, initial-scale=1"> so mobile clients '
                           "don't zoom out the email and media queries apply."), []


@rule("apple-reformatting", "Apple Mail may auto-resize the layout", [("apple-mail", "ios")])
def r_apple(det, ctx):
    if not any((n.get("name") or "").lower() == "x-apple-disable-message-reformatting" for n in det.doc.find("meta")):
        return "info", ('Add <meta name="x-apple-disable-message-reformatting"> to stop Apple Mail iOS from scaling the '
                        "email. Also consider a[x-apple-data-detectors] styles so auto-linked dates/addresses keep your colours."), []


@rule("font-stack-generic", "font-family without a generic fallback", ALL)
def r_font_generic(det, ctx):
    hits = []
    for d, tag, where, _ in det.css_decls:
        if d.prop in ("font-family",) or (d.prop == "font" and "," in d.value):
            fonts = _first_font(d.value if d.prop == "font-family" else d.value.split(" ", 1)[-1])
            if fonts and not (set(fonts) & GENERIC_FONTS) and not any(f in ("inherit", "initial") for f in fonts):
                hits.append({"line": d.line, "snippet": f"{d.prop}: {d.value[:60]}"})
    if hits:
        return "warning", ("End every font stack with a generic family (sans-serif / serif / monospace) so clients "
                           "without your font don't fall back to their own default (often Times New Roman)."), hits[:10]


@rule("outlook-webfont-fallback", "Web font first in stack (classic Outlook falls back to Times New Roman)", OUTLOOK_WIN)
def r_webfont(det, ctx):
    hits = []
    for d, tag, where, _ in det.css_decls:
        if d.prop == "font-family":
            fonts = _first_font(d.value)
            if fonts and fonts[0] not in SYSTEM_FONTS:
                hits.append({"line": d.line, "snippet": f"font-family: {d.value[:60]}"})
    if hits and not re.search(r"mso-font-alt|font-family", det.doc.mso_text(), re.I) and "mso-font-alt" not in det.html:
        return "warning", ("When the first font in a stack is a web font, classic Outlook ignores the rest of the stack and "
                           "renders Times New Roman. Add an Outlook-only override in <head>: <!--[if mso]><style>"
                           "body, table, td, p, a, span { font-family: Arial, sans-serif !important; }</style><![endif]-->, "
                           "or wrap @font-face/@import in <!--[if !mso]><!-->…<!--<![endif]-->."), hits[:10]


@rule("mso-line-height", "line-height without mso-line-height-rule", OUTLOOK_WIN, "caniemail:css-line-height#1")
def r_lh(det, ctx):
    if "mso-line-height-rule" in det.html:
        return None
    hits = [{"line": d.line, "snippet": f"line-height: {d.value}"} for d, *_ in det.css_decls
            if d.prop == "line-height" and re.search(r"\d(px|pt)", d.value)]
    if hits:
        return "info", ("Classic Outlook treats px line-heights inconsistently (caniemail css-line-height#1). Add "
                        "mso-line-height-rule:exactly; before line-height on text cells and spacers."), hits[:8]


@rule("important-syntax", "!important written in a way some clients drop", OUTLOOK_WIN + GMAIL, "caniemail:css-important#1,#4")
def r_important(det, ctx):
    hits = []
    for d, *_ in det.css_decls:
        raw = d.raw
        if re.search(r"!\s*IMPORTANT|!\s*Important", raw):
            hits.append({"line": d.line, "snippet": raw[:60] + "  (Gmail: lowercase only)"})
        elif re.search(r"[^\s]!important", raw):
            hits.append({"line": d.line, "snippet": raw[:60] + "  (Outlook: needs a space before)"})
    if hits:
        return "warning", "Write ' !important' (lowercase, with a space before it). autofix.py normalises this.", hits[:10]


@rule("table-reset", "Layout <table> without cellpadding/cellspacing/border reset", OUTLOOK_WIN)
def r_table(det, ctx):
    hits = [{"line": n.line, "snippet": "<table> missing " + ", ".join(a for a in ("cellpadding", "cellspacing", "border") if not n.has(a))}
            for n in det.doc.find("table") if not (n.has("cellpadding") and n.has("cellspacing"))]
    if hits:
        return "info", ('Add role="presentation" cellpadding="0" cellspacing="0" border="0" to layout tables; default '
                        "cell spacing/padding create unexpected gaps (notably in classic Outlook)."), hits[:10]


@rule("div-layout", "Div-based layout with no table structure", OUTLOOK_WIN, "caniemail:css-width#1")
def r_divs(det, ctx):
    if det.doc.find("table"):
        return None
    sized = [n for n in det.doc.find("div") if re.search(r"(max-)?width\s*:", n.get("style") or "")]
    if sized:
        return "error", ("No <table> in the email. Classic Outlook ignores width/max-width on <div> (caniemail "
                         "css-width#1, css-max-width), so the layout stretches or collapses. Use a centred "
                         "<table role=\"presentation\" width=\"600\"> wrapper or MSO ghost tables around divs."), \
            [{"line": n.line, "snippet": f"<div style=\"{(n.get('style') or '')[:50]}\">"} for n in sized[:5]]


@rule("dark-mode-unhandled", "No dark-mode handling", [("gmail", "ios"), ("gmail", "android"), ("outlook", "outlook-com"),
                                                        ("outlook", "ios"), ("outlook", "android"), ("outlook", "windows"),
                                                        ("apple-mail", "ios"), ("apple-mail", "macos")])
def r_dark(det, ctx):
    if "prefers-color-scheme" in det.html or 'name="color-scheme"' in det.html.lower():
        return None
    return "info", ("Dark mode isn't addressed. Gmail apps and Outlook apps/Outlook.com partially or fully invert colours; "
                    "Apple Mail applies dark mode when color-scheme allows it. Use logos with transparent background "
                    "plus a light outline/glow, avoid pure #000/#fff text-on-image, and optionally add "
                    "<meta name=\"color-scheme\" content=\"light dark\"> + @media (prefers-color-scheme: dark) overrides."), []


@rule("yahoo-first-head", "Single <head> with <style> (Yahoo/AOL mobile drop the first head)",
      [("yahoo", "ios"), ("yahoo", "android"), ("aol", "ios"), ("aol", "android")], "caniemail:html-style#3")
def r_yahoo_head(det, ctx):
    heads = det.doc.find("head")
    if len(heads) == 1 and any(s["node"].inside("head") for s in det.doc.styles):
        return "info", ("caniemail notes that Yahoo/AOL mobile apps remove the first <head>, so its <style> is lost. If your "
                        "mobile styles matter there, add an empty <head></head> before the real one or duplicate critical "
                        "<style> in a second <head>. Inline styles are unaffected."), []


@rule("http-images", "Images over plain http://", ALL)
def r_http(det, ctx):
    hits = [{"line": n.line, "snippet": (n.get("src") or "")[:60]} for n in det.doc.find("img")
            if (n.get("src") or "").lower().startswith("http://")]
    if hits:
        return "info", "Serve images over https://. Some clients/proxies block or warn on insecure content.", hits[:8]


@rule("display-none-no-mso-hide", "display:none without mso-hide:all", OUTLOOK_WIN, "caniemail:css-display-none#1")
def r_hide(det, ctx):
    hits = [{"line": d.line, "snippet": "display:none"} for d, tag, where, _ in det.css_decls
            if d.prop == "display" and d.value.strip().lower().startswith("none") and where == "style="]
    if hits and "mso-hide" not in det.html:
        return "warning", ("Classic Outlook doesn't inherit display:none onto nested tables (caniemail css-display-none#1). "
                           "Add mso-hide:all alongside display:none (and wrap mobile-only content in <!--[if !mso]><!-->)."), hits[:8]


# --------------------------------------------------------------------------- runner

def _targets_hit(rule_clients, targets):
    if rule_clients is None:
        return list(targets)
    tset = set(targets)
    return [c for c in rule_clients if c in tset]


def run_rules(det, targets, meta):
    out = []
    for r in RULES:
        hit_clients = _targets_hit(r["clients"], targets)
        if not hit_clients:
            continue
        res = r["fn"](det, meta)
        if not res:
            continue
        sev, msg, occ = res
        out.append({
            "type": "rule", "id": r["id"], "slug": None, "severity": sev, "title": r["title"],
            "message": msg,
            "clients": {"fail": [core.label(a, b) for a, b in hit_clients] if r["clients"] else ["all clients"],
                        "partial": [], "collateral": [], "covered_by_fallback": []},
            "client_keys": sorted({f"{a}/{b}" for a, b in hit_clients}),
            "notes": {}, "occurrences": occ, "occurrence_count": len(occ),
            "fallback_detected": None, "fix": None, "source": r["source"], "url": None,
        })
    return out
