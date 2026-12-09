"""Detect caniemail features + client quirks in email HTML and grade them.

Severity model (goal: the email works everywhere, including classic Outlook):
  error    breaks in a MAJOR client (or makes a client drop other CSS too), no fallback found
  warning  breaks only in minor clients, or a decorative/enhancement feature fails somewhere,
           or a known quirk is likely to bite
  info     partial support worth knowing; nothing visibly breaks in the common case
"""
import re

import _core as core
from _doc import Document, parse_css, parse_decls, selector_subject_tag, blank_comments

# --------------------------------------------------------------------------- classification

ENHANCEMENT = {
    "css-box-shadow", "css-text-shadow", "css-border-radius", "css-border-radius-logical", "css-opacity",
    "css-transition", "css-animation", "css-at-keyframes", "css-transform", "css-filter", "css-backdrop-filter",
    "css-mix-blend-mode", "css-background-blend-mode", "css-cursor", "css-outline", "css-outline-offset",
    "css-pseudo-class-hover", "css-pseudo-class-focus", "css-pseudo-class-active", "css-pseudo-class-visited",
    "css-pseudo-class-focus-visible", "css-pseudo-class-focus-within", "css-pseudo-class-link",
    "css-at-media-prefers-color-scheme", "css-at-media-prefers-reduced-motion", "css-at-media-hover",
    "css-at-media-device-pixel-ratio", "css-at-media-orientation", "css-color-scheme", "html-meta-color-scheme",
    "css-text-decoration-color", "css-text-decoration-style", "css-text-decoration-thickness",
    "css-text-decoration-skip-ink", "css-text-underline-offset", "css-text-underline-position", "css-hyphens",
    "css-hyphenate-character", "css-hyphenate-limit-chars", "css-font-kerning", "css-text-wrap", "css-accent-color",
    "css-scroll-snap", "css-user-select", "css-at-font-face", "css-at-import", "html-link", "css-at-media",
    "html-aria-describedby", "html-aria-hidden", "html-aria-label", "html-aria-labelledby", "html-aria-live",
    "html-role", "html-lang", "html-loading-attribute", "css-function-light-dark", "css-text-emphasis",
    "css-text-emphasis-position", "css-font-stretch", "css-font-size-adjust", "css-text-overflow",
    "css-pseudo-element-placeholder", "css-pseudo-element-marker", "html-abbr", "html-dfn", "bimi",
    "css-letter-spacing", "css-word-spacing", "css-text-indent", "css-tab-size", "css-resize",
    "css-object-fit", "css-object-position", "html-srcset", "html-picture",
    "css-word-break", "css-overflow-wrap", "css-word-wrap", "css-white-space-collapse", "css-text-align-last",
    "css-text-justify", "css-orphans", "css-widows",
}
# Unsupported = silently ignored, nothing visible breaks.
NEUTRAL = {"html-doctype", "html-target", "html-lang", "html-role", "html-aria-describedby", "html-aria-hidden", "html-aria-label",
           "html-aria-labelledby", "html-aria-live", "html-loading-attribute", "bimi"}
STRUCTURAL = {
    "html-body", "html-doctype", "html-style", "html-comments", "css-comments", "html-div", "html-span", "html-p", "html-table",
    "html-img", "css-selector-class", "css-selector-type", "css-selector-descendant", "css-selector-grouping",
    "css-selector-id", "css-selector-chaining", "css-selector-universal", "css-important", "html-h1-h6",
    "css-unit-px", "css-unit-percent", "html-mailto-links", "html-width", "html-height", "html-align",
    "html-valign", "html-cellpadding", "html-cellspacing", "html-strong", "css-display",
}

BG_SLUGS = {"css-background-image", "css-linear-gradient", "css-radial-gradient", "css-conic-gradient", "css-background"}
# Values inside these properties only matter decoratively (rgba() in a box-shadow, etc.)
DECORATIVE_PROPS = re.compile(r"^(-\w+-)?(box-shadow|text-shadow|border-radius|outline.*|transition.*|animation.*|filter|"
                              r"backdrop-filter|cursor|text-decoration-color|caret-color|accent-color)$")

# Fallbacks that, if present in MSO conditional comments, cover classic Outlook.
FALLBACKS = {
    "css-background-image": (r"<v:(rect|fill|image|background|roundrect)\b", "VML background"),
    "css-background": (r"<v:(rect|fill|image|background|roundrect)\b", "VML background"),
    "css-background-position": (r"<v:(rect|fill|image|background)\b", "VML background"),
    "css-background-repeat": (r"<v:(rect|fill|image|background)\b", "VML background"),
    "css-background-size": (r"<v:(rect|fill|image|background)\b", "VML background"),
    "css-background-origin": (r"<v:(rect|fill|image|background)\b", "VML background"),
    "css-background-clip": (r"<v:(rect|fill|image|background)\b", "VML background"),
    "css-linear-gradient": (r"<v:fill[^>]*type=\"?gradient", "VML gradient"),
    "css-radial-gradient": (r"<v:fill[^>]*type=\"?gradient", "VML gradient"),
    "css-border-radius": (r"<v:roundrect\b", "VML roundrect"),
    "css-display-flex": (r"<table\b", "MSO ghost table"),
    "css-display-grid": (r"<table\b", "MSO ghost table"),
    "css-flex-wrap": (r"<table\b", "MSO ghost table"),
    "css-flex-direction": (r"<table\b", "MSO ghost table"),
    "css-gap": (r"<table\b", "MSO ghost table"),
    "css-max-width": (r"<table\b", "MSO ghost table"),
    "css-float": (r"<table\b", "MSO ghost table"),
    "css-display": (r"<table\b", "MSO ghost table"),
    "css-min-width": (r"<table\b", "MSO ghost table"),
    "css-width": (r"<table\b", "MSO ghost table"),
    "css-height": (r"<table\b", "MSO ghost table"),
    "css-padding": (r"<table\b", "MSO ghost table"),
    "css-margin": (r"<table\b", "MSO ghost table"),
    "css-at-media": (r"", "Outlook shows the desktop layout"),
}
GLOBAL_FALLBACKS = {"css-display-none": (r"mso-hide\s*:\s*all", "mso-hide:all")}

# Destructive notes that only apply under a condition (occurrence -> bool).
_WS_COLOR = re.compile(r"\b(rgba?|hsla?)\(\s*-?[\d.]+%?\s+-?[\d.]", re.I)
def _comment_collateral(occs, note):
    inline = any(o["where"] == "style=" for o in occs)
    block = any(o["where"] == "<style>" for o in occs)
    n = note.lower()
    hit_inline = bool(re.search(r"(inside|inline) `?style`? attribute (strips|is removed)|entire inline `?style`? attribute", n))
    hit_block = bool(re.search(r"entire rule is removed", n))
    return (inline and hit_inline) or (block and hit_block)


# (occurrences, note text) -> does this destructive note actually apply here?
DESTRUCTIVE_CONDITIONS = {
    "css-rgb": lambda occs, note: any(_WS_COLOR.search(o.get("value") or "") for o in occs),
    "css-rgba": lambda occs, note: any(_WS_COLOR.search(o.get("value") or "") for o in occs),
    "css-comments": _comment_collateral,
}

# --------------------------------------------------------------------------- detection maps

TAG_MAP = {"ul": "html-lists", "ol": "html-lists", "dl": "html-lists", "h1": "html-h1-h6", "h2": "html-h1-h6",
           "h3": "html-h1-h6", "h4": "html-h1-h6", "h5": "html-h1-h6", "h6": "html-h1-h6",
           "map": "html-image-maps", "area": "html-image-maps", "svg": "html-svg"}
ATTR_MAP = {"align": "html-align", "valign": "html-valign", "background": "html-background",
            "cellpadding": "html-cellpadding", "cellspacing": "html-cellspacing", "dir": "html-dir",
            "lang": "html-lang", "hidden": "html-hidden", "required": "html-required", "role": "html-role",
            "target": "html-target", "loading": "html-loading-attribute", "srcset": "html-srcset",
            "sizes": "html-srcset", "popover": "html-popover", "inert": "css-inert-attribute",
            "command": "html-command-attribute", "commandfor": "html-command-attribute", "usemap": "html-image-maps",
            "aria-describedby": "html-aria-describedby", "aria-hidden": "html-aria-hidden",
            "aria-label": "html-aria-label", "aria-labelledby": "html-aria-labelledby", "aria-live": "html-aria-live"}
UNIT_MAP = {"px": "css-unit-px", "em": "css-unit-em", "rem": "css-unit-rem", "%": "css-unit-percent",
            "pt": "css-unit-pt", "vh": "css-unit-vh", "vw": "css-unit-vw", "vmin": "css-unit-vmin",
            "vmax": "css-unit-vmax", "ch": "css-unit-ch", "ex": "css-unit-ex", "cm": "css-unit-cm",
            "mm": "css-unit-mm", "in": "css-unit-in", "pc": "css-unit-pc"}
FUNC_MAP = {"calc": "css-unit-calc", "rgb": "css-rgb", "rgba": "css-rgba", "clamp": "css-function-clamp",
            "min": "css-function-min", "max": "css-function-max", "light-dark": "css-function-light-dark",
            "linear-gradient": "css-linear-gradient", "radial-gradient": "css-radial-gradient",
            "conic-gradient": "css-conic-gradient", "repeating-linear-gradient": "css-linear-gradient",
            "repeating-radial-gradient": "css-radial-gradient", "lch": "css-modern-color",
            "oklch": "css-modern-color", "lab": "css-modern-color", "oklab": "css-modern-color", "var": "css-variables"}
IMG_EXT = {"png": "image-png", "jpg": "image-jpg", "jpeg": "image-jpg", "gif": "image-gif", "webp": "image-webp",
           "avif": "image-avif", "svg": "image-svg", "bmp": "image-bmp", "tif": "image-tiff", "tiff": "image-tiff",
           "ico": "image-ico", "heic": "image-heif", "heif": "image-heif", "apng": "image-apng", "mp4": "image-mp4"}
MEDIA_FEATURES = {"prefers-color-scheme": "css-at-media-prefers-color-scheme",
                  "prefers-reduced-motion": "css-at-media-prefers-reduced-motion",
                  "orientation": "css-at-media-orientation", "hover": "css-at-media-hover",
                  "any-hover": "css-at-media-hover", "-webkit-device-pixel-ratio": "css-at-media-device-pixel-ratio",
                  "-webkit-min-device-pixel-ratio": "css-at-media-device-pixel-ratio",
                  "min-resolution": "css-at-media-device-pixel-ratio"}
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
              ("border-image", "css-border-image"), ("border-spacing", "css-border-spacing"),
              ("border-collapse", "css-border-collapse"), ("border-", "css-border"), ("margin-", "css-margin"),
              ("padding-", "css-padding"), ("grid-template", "css-grid-template"), ("grid-", "css-display-grid"),
              ("scroll-snap", "css-scroll-snap"), ("animation", "css-animation"), ("transition", "css-transition"),
              ("column-", "css-column-layout-properties"), ("list-style", "css-list-style"),
              ("text-decoration", "css-text-decoration"), ("flex-", "css-display-flex"),
              ("background-", "css-background"), ("mask", "css-mask-image")]
SYSTEM_FONTS = {"arial", "helvetica", "helvetica neue", "verdana", "tahoma", "trebuchet ms", "georgia",
                "times", "times new roman", "courier", "courier new", "segoe ui", "calibri", "cambria",
                "lucida grande", "lucida sans unicode", "lucida console", "geneva", "garamond", "palatino",
                "palatino linotype", "book antiqua", "impact", "comic sans ms", "roboto", "-apple-system",
                "blinkmacsystemfont", "system-ui", "sans-serif", "serif", "monospace", "cursive", "fantasy",
                "san francisco", "sf pro text", "sf pro display", "consolas", "menlo", "monaco", "aptos",
                "inherit", "initial", "ui-sans-serif", "ui-serif", "ui-monospace"}
GENERIC_FONTS = {"sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui"}


class Detector:
    def __init__(self, html):
        self.html = html
        self.doc = Document(html)
        self.occ = {}          # slug -> list of occurrence dicts
        self.css_decls = []    # (decl, tag, where, node_or_rule)
        self.feats = core.features()
        self.idx = core.name_index()
        self._run()

    _in_media = False

    def add(self, slug, line, where, snippet, tag=None, prop=None, value=None, fallback=False):
        if slug and slug in self.feats:
            self.occ.setdefault(slug, []).append({"line": line, "where": where, "snippet": snippet[:100],
                                                  "tag": tag, "prop": prop, "value": value, "fallback": fallback,
                                                  "in_media": self._in_media})

    # -- CSS
    def css_value_features(self, prop, value):
        bare = re.sub(r"^-(webkit|moz|ms|o)-", "", prop)
        v = value.lower()
        out = []
        if prop.startswith("--"):
            return ["css-variables"]
        if prop.startswith("mso-"):
            return []
        if bare == "display":
            first = v.split()[0] if v.split() else ""
            out.append({"flex": "css-display-flex", "inline-flex": "css-display-flex", "grid": "css-display-grid",
                        "inline-grid": "css-display-grid", "none": "css-display-none"}.get(first, "css-display"))
        elif bare == "flex-direction":
            out.append("css-flex-direction" if "column" in v else "css-display-flex")
        elif bare == "flex-wrap":
            out.append("css-flex-wrap" if "wrap" in v and "nowrap" not in v else "css-display-flex")
        elif bare in ("width", "height", "max-width", "max-height", "min-width", "min-height"):
            out.append("css-" + bare)
        elif bare in self.idx and self.idx[bare].startswith("css-"):
            out.append(self.idx[bare])
        else:
            for pre, slug in PREFIX_MAP:
                if bare.startswith(pre):
                    out.append(slug)
                    break
        if "background" in bare and "url(" in v:
            out.append("css-background-image")
        for fm in re.finditer(r"([a-z-]+)\(", v):
            out.append(FUNC_MAP.get(fm.group(1)))
        for um in re.finditer(r"(?<![\w#.-])-?\d*\.?\d+(px|r?em|%|pt|vh|vw|vmin|vmax|ch|ex|cm|mm|in|pc)(?![\w-])", v):
            out.append(UNIT_MAP.get(um.group(1)))
        for kw, slug in (("fit-content", "css-intrinsic-size"), ("min-content", "css-intrinsic-size"),
                         ("max-content", "css-intrinsic-size"), ("system-ui", "css-sytem-ui"),
                         ("ui-sans-serif", "css-sytem-ui"), ("ui-serif", "css-sytem-ui"),
                         ("ui-monospace", "css-sytem-ui"), ("ui-rounded", "css-sytem-ui")):
            if kw in v:
                out.append(slug)
        if re.search(r"\binitial\b", v):
            out.append("css-unit-initial")
        return [s for s in out if s]

    def scan_decls(self, decls, where, tag, ctx=None):
        has_bgcolor = any(p.prop == "background-color" or (p.prop == "background" and re.search(r"#[0-9a-f]{3,8}\b", p.value, re.I)
                          and "url(" not in p.value and "gradient" not in p.value) for p in decls) \
            or (hasattr(ctx, "has") and ctx.has("bgcolor"))
        for i, d in enumerate(decls):
            self.css_decls.append((d, tag, where, ctx))
            ev = f"{d.prop}: {d.value}{' !important' if d.important else ''}"
            same_before = [p for p in decls[:i] if p.prop == d.prop]
            for slug in self.css_value_features(d.prop, d.value):
                # a safer declaration of the same property earlier in the block = author-provided fallback
                fb = any(slug not in self.css_value_features(p.prop, p.value) for p in same_before)
                if slug in BG_SLUGS and has_bgcolor:
                    fb = True
                self.add(slug, d.line, where, ev, tag, d.prop, d.value, fallback=fb)
            if d.important:
                self.add("css-important", d.line, where, ev, tag, d.prop, d.raw)

    def scan_selector(self, sel, line):
        for pm in re.finditer(r"(::?)([\w-]+)", sel):
            name = pm.group(2).lower()
            el = pm.group(1) == "::" or name in ("before", "after", "first-letter", "first-line")
            self.add(("css-pseudo-element-" if el else "css-pseudo-class-") + name, line, "<style>", sel)
        checks = [("css-selector-attribute", r"\["), ("css-selector-child", r"\S\s*>\s*\S"),
                  ("css-selector-adjacent-sibling", r"\S\s*\+\s*\S"), ("css-selector-general-sibling", r"\S\s*~\s*\S"),
                  ("css-selector-universal", r"\*"), ("css-selector-id", r"#[\w-]"), ("css-selector-grouping", r","),
                  ("css-selector-descendant", r"[\w\]\)]\s+[.#\w*\[]"), ("css-selector-class", r"\.[A-Za-z_]"),
                  ("css-selector-type", r"(^|[\s>+~,(])[a-zA-Z][\w-]*")]
        for slug, rx in checks:
            if re.search(rx, sel):
                self.add(slug, line, "<style>", sel)
        if re.search(r"[\w\]\)][.#\[][\w-]", re.sub(r":[\w-]+(\([^)]*\))?", "", sel)):
            self.add("css-selector-chaining", line, "<style>", sel)

    def scan_style_block(self, s):
        text, line, off = s["text"], s["line"], s["offset"]
        for m in re.finditer(r"/\*", text):
            self.add("css-comments", line + text[:m.start()].count("\n"), "<style>", "/* … */")
        for r in parse_css(text, off, line):
            if r.kind == "at":
                at_slug = "css-at-" + r.name
                self.add(at_slug, r.line, "<style>", f"@{r.name} {r.prelude or ''}".strip())
                if r.name == "media":
                    for feat, slug in MEDIA_FEATURES.items():
                        if re.search(r"\(\s*(min-|max-)?" + re.escape(feat) + r"\b", r.prelude or ""):
                            self.add(slug, r.line, "<style>", f"@media {r.prelude}")
                if r.name in ("keyframes", "-webkit-keyframes"):
                    self.add("css-at-keyframes", r.line, "<style>", f"@keyframes {r.prelude}")
                if r.name not in ("font-face",):
                    self.scan_decls(r.decls, "<style>", None, r)
                continue
            self._in_media = any(p.startswith("@media") for p in r.parents)
            if r.name == "nested":
                self.add("css-nesting", r.line, "<style>", r.selector)
            for sel in r.selector.split(","):
                self.scan_selector(sel.strip(), r.line)
            self.scan_decls(r.decls, "<style>", selector_subject_tag(r.selector.split(",")[-1]), r)
            self._in_media = False

    # -- HTML
    def _run(self):
        d = self.doc
        if any(x.lower().strip().startswith("doctype html") and "public" not in x.lower() for x in d.decls):
            self.add("html-doctype", 1, "html", "<!DOCTYPE html>")
        for text, line, _ in d.regular_comments():
            self.add("html-comments", line, "html", "<!-- … -->")
        for s in d.styles:
            self.scan_style_block(s)
        for n in d.nodes:
            tag, line = n.tag, n.line
            ev = f"<{tag}>"
            if tag in TAG_MAP:
                self.add(TAG_MAP[tag], line, "html", ev, tag)
            elif tag in self.idx and self.idx[tag].startswith("html-"):
                self.add(self.idx[tag], line, "html", ev, tag)
            if tag == "input":
                t = (n.get("type") or "text").lower()
                self.add("html-input-" + t, line, "html", f'<input type="{t}">', tag)
            if tag == "button":
                t = (n.get("type") or "submit").lower()
                self.add("html-button-" + t, line, "html", f'<button type="{t}">', tag)
            if tag == "meta" and (n.get("name") or "").lower() in ("color-scheme", "supported-color-schemes"):
                self.add("html-meta-color-scheme", line, "html", f'<meta name="{n.get("name")}">', tag)
            if tag in ("a", "area"):
                href = (n.get("href") or "").strip()
                if href.startswith("#") and len(href) > 1:
                    self.add("html-anchor-links", line, "html", f'href="{href[:40]}"', tag)
                if href.lower().startswith("mailto:"):
                    self.add("html-mailto-links", line, "html", "mailto:", tag)
            for key in ("src", "background", "srcset", "poster"):
                src = (n.get(key) or "").strip()
                if not src:
                    continue
                if src.startswith("data:image"):
                    self.add("image-base64", line, "html", f"{key}=data:image…", tag)
                    mm = re.match(r"data:image/(\w+)", src)
                    if mm:
                        self.add(IMG_EXT.get(mm.group(1).lower()), line, "html", f"data:image/{mm.group(1)}", tag)
                    continue
                for url in re.split(r",\s+", src):
                    u = url.split()[0] if url.split() else ""
                    mm = re.search(r"\.(\w{2,4})(\?|#|$)", u)
                    if mm and mm.group(1).lower() in IMG_EXT:
                        self.add(IMG_EXT[mm.group(1).lower()], line, "html", f"{key}=…{u[-50:]}", tag)
            for k, v in n.attrs:
                if k in ATTR_MAP:
                    self.add(ATTR_MAP[k], line, "html", f'{k}="{(v or "")[:24]}" on <{tag}>', tag)
                elif k in ("width", "height") and tag in ("img", "table", "td", "th", "tr", "col"):
                    self.add("html-" + k, line, "html", f'{k}="{v}" on <{tag}>', tag)
            style = n.get("style")
            if style:
                if "/*" in style:
                    self.add("css-comments", line, "style=", "/* … */ in style attribute", tag)
                self.scan_decls(parse_decls(blank_comments(style), 0, line), "style=", tag, n)
        # url() images in CSS
        for dcl, tag, where, _ in self.css_decls:
            for mm in re.finditer(r"url\(\s*['\"]?([^'\")]+)", dcl.value):
                u = mm.group(1)
                if u.startswith("data:image"):
                    self.add("image-base64", dcl.line, where, "url(data:image…)", tag)
                ext = re.search(r"\.(\w{2,4})(\?|#|$)", u)
                if ext and ext.group(1).lower() in IMG_EXT:
                    self.add(IMG_EXT[ext.group(1).lower()], dcl.line, where, f"url(…{u[-40:]})", tag)
        # <body> only matters when it carries presentation
        bodies = d.find("body")
        if bodies:
            b = bodies[0]
            st = (b.get("style") or "").lower()
            if any(b.has(a) for a in ("bgcolor", "background", "text", "link")) or \
                    re.search(r"(background|color|font|width|text-align)", st):
                self.occ["html-body"] = [{"line": b.line, "where": "html", "snippet": "<body> with style/bgcolor/class",
                                          "tag": "body", "prop": None, "value": None}]
            else:
                self.occ.pop("html-body", None)


# --------------------------------------------------------------------------- scoped notes

_NEG = re.compile(r"(not supported|aren't supported|isn't supported|does not support|doesn't support|"
                  r"is not|are not|but not|not with|ignored|are stripped|is stripped|removed)", re.I)


def note_scope(text):
    """Extract an element or value scope from a partial-support note.
    Returns dict(kind='only_tags'|'not_tags'|'not_values'|'negative', items=set) or None."""
    t = text
    m = re.search(r"[Oo]nly (?:supported|works?) on (table cells|`?<(\w+)>`? elements?|`<(\w+)>`)", t)
    if m:
        if m.group(1) == "table cells":
            return {"kind": "only_tags", "items": {"td", "th"}}
        return {"kind": "only_tags", "items": {m.group(2) or m.group(3)}}
    m = re.search(r"(?:[Nn]ot supported|[Dd]oes(?:n't| not) work) (?:on|when applied directly to) (.+?)(?:elements?|$|\.)", t)
    if m:
        tags = set(re.findall(r"<(\w+)>", m.group(1)))
        if tags:
            return {"kind": "not_tags", "items": tags}
    m = re.search(r"[Dd]oesn't work on `<(\w+)>` elements", t)
    if m:
        return {"kind": "not_tags", "items": {m.group(1)}}
    if re.search(r"[Nn]egative values (are|is) not supported", t):
        return {"kind": "negative", "items": set()}
    if re.search(r"Not supported with (non Google|Hotmail|Outlook)", t):
        return None
    # value tokens in the negative clause
    m = re.search(r"but not (.*)", t)
    clause = m.group(1) if m else None
    if clause is None:
        m = re.search(r"^(.*?)\b(?:values? (?:is|are) not supported|is not supported|are not supported|not supported)", t)
        clause = m.group(1) if m else None
    if clause:
        toks = {x.strip().lower() for x in re.findall(r"`([^`]+)`", clause)}
        toks = {x for x in toks if "<" not in x and " " not in x and len(x) < 30}
        if toks:
            return {"kind": "not_values", "items": toks}
    return None


_NONE_NEUTRAL = re.compile(r"^(outline|border(-\w+)*|box-shadow|text-shadow|background-image|list-style(-image)?|"
                           r"max-width|max-height|transform|filter|animation|transition)$")
_ZERO = re.compile(r"^\s*(0(px|em|rem|%|pt)?\s*)+$")


def violates(scope, occ):
    if scope is None:
        return None
    if occ.get("value") is not None and _ZERO.match(occ["value"] or ""):
        return False   # a zero reset loses nothing when ignored
    tag = (occ.get("tag") or "").lower() or None
    if scope["kind"] == "only_tags":
        return None if tag is None else tag not in scope["items"]
    if scope["kind"] == "not_tags":
        return None if tag is None else tag in scope["items"]
    val = (occ.get("value") or "").lower()
    if not occ.get("prop"):
        return None
    if scope["kind"] == "negative":
        return bool(re.search(r"(^|[\s(,])-\d", val))
    if scope["kind"] == "not_values":
        for tok in scope["items"]:
            if tok in core.SHORT_PLATFORM or tok == occ.get("prop"):
                continue
            if re.fullmatch(r"r?em|px|%|v[hw]|vmin|vmax|ch|ex|pt", tok):
                if re.search(r"\d" + re.escape(tok) + r"(?![\w])", val):
                    return True
            elif re.search(r"(?<![\w-])" + re.escape(tok) + r"(?![\w-])", val):
                return True
        return False
    return None


# --------------------------------------------------------------------------- analysis

SEV_RANK = {"error": 3, "warning": 2, "info": 1}


def _fix_for(slug):
    fx = core.fixes().get(slug)
    return fx.get("fix") if isinstance(fx, dict) else fx


def grade_feature(slug, occs, targets, mso_text, html):
    f = core.features()[slug]
    by = core.support_by_client(f, targets)
    if occs and all(o.get("in_media") for o in occs) and slug != "css-at-media":
        media = core.features().get("css-at-media")
        no_media = {(fa, pl) for fa, pl in targets if media and (core.latest(media, fa, pl) or (0, "u"))[1] == "n"}
        by = {k: [e for e in v if (e[0], e[1]) not in no_media] for k, v in by.items()}
    destructive = core.destructive_notes(f)
    notes = f.get("notes_by_num") or {}
    fail, partial, collateral, scoped = {}, {}, {}, {}
    for fam, plat, ver, ns in by["n"]:
        fail[(fam, plat)] = ns
    for fam, plat, ver, ns in by["a"]:
        eff = None   # None = unknown scope -> partial; True = violated -> fail; False = not affected
        for num in ns:
            sc = note_scope(notes.get(num, ""))
            if sc is None:
                continue
            results = [violates(sc, o) for o in occs]
            if any(r is True for r in results):
                eff = True
                scoped.setdefault((fam, plat), []).append(num)
            elif eff is None and results and all(r is False for r in results):
                eff = False
        if eff is True:
            fail[(fam, plat)] = ns
        elif eff is None:
            partial[(fam, plat)] = ns
    for fam, plat, ver, ns in by["n"] + by["a"]:
        for num in ns:
            if num in destructive:
                cond = DESTRUCTIVE_CONDITIONS.get(slug)
                if cond is None or cond(occs, notes.get(num, "")):
                    collateral[(fam, plat)] = notes.get(num, "")
    fallback = None
    if slug in FALLBACKS:
        rx, kind = FALLBACKS[slug]
        if rx == "" or (mso_text and re.search(rx, mso_text, re.I)):
            fallback = kind
    if slug in GLOBAL_FALLBACKS:
        rx, kind = GLOBAL_FALLBACKS[slug]
        if re.search(rx, html, re.I):
            fallback = kind
    # A list in `fail` order (not a set) so the JSON output is the same on every run and matches Node.
    covered = [fp for fp in fail if fp in core.CLASSIC_OUTLOOK] if fallback else []
    major_fail = [fp for fp in fail if fp in core.MAJOR and fp not in covered]
    any_fail = [fp for fp in fail if fp not in covered]
    major_coll = [fp for fp in collateral if fp in core.MAJOR]

    neutral_values = bool(occs) and all(o.get("prop") and (
        _ZERO.match(o.get("value") or "x")
        or re.fullmatch(r"\s*(auto|inherit|initial|unset|normal)\s*", o.get("value") or "")
        or (re.fullmatch(r"\s*none\s*", o.get("value") or "") and _NONE_NEUTRAL.match(o["prop"])))
        for o in occs)
    enhancement = slug in ENHANCEMENT or (occs and all(o.get("prop") and DECORATIVE_PROPS.match(o["prop"]) for o in occs))
    author_fallback = bool(occs) and all(o.get("fallback") for o in occs)
    if major_coll:
        sev = "error"
    elif collateral:
        sev = "warning"
    elif major_fail:
        sev = "warning" if enhancement or author_fallback else "error"
    elif any_fail:
        sev = "info" if enhancement or author_fallback else "warning"
    elif partial or covered:
        sev = "info"
    else:
        return None
    if slug in STRUCTURAL and not collateral and sev != "info":
        sev = "warning" if major_fail else "info"
    if (slug in NEUTRAL or neutral_values) and not collateral:
        sev = "info"
        if neutral_values and any_fail:
            msg_bits_extra = "only reset/neutral values (0, auto) are used, so being ignored is harmless"
        else:
            msg_bits_extra = None
    else:
        msg_bits_extra = None

    def labels(pairs):
        return core.compress([(f_, p_, "", list(ns)) for (f_, p_), ns in pairs.items()], targets) if pairs else ""

    used_notes = set()
    for d in (fail, partial):
        for v in d.values():
            used_notes |= set(v)
    for k in collateral:
        used_notes |= {n for n in (by_notes(by, k)) if n in destructive}
    msg_bits = []
    if collateral:
        msg_bits.append("COLLATERAL: makes " + core.compress([(a, b, "", []) for a, b in collateral], targets)
                        + " drop surrounding CSS")
    if major_fail:
        msg_bits.append("FAILS in major: " + labels({k: fail[k] for k in major_fail}))
    minor_fail = [k for k in any_fail if k not in major_fail]
    if minor_fail:
        msg_bits.append(("fails in minor: " if major_fail else "fails only in minor clients: ")
                        + labels({k: fail[k] for k in minor_fail}))
    if covered:
        msg_bits.append(f"Outlook Windows covered by {fallback}")
    if msg_bits_extra:
        msg_bits.append(msg_bits_extra)
    if author_fallback and any_fail:
        msg_bits.append("a fallback declaration is present, so failing clients degrade gracefully")
    if partial:
        mp = {k: v for k, v in partial.items() if k in core.MAJOR}
        rest = {k: v for k, v in partial.items() if k not in core.MAJOR}
        if mp:
            msg_bits.append("partial in major: " + labels(mp))
        if rest:
            msg_bits.append("partial in minor: " + labels(rest))
    return {
        "type": "feature", "id": slug, "slug": slug, "severity": sev, "title": f["title"],
        "category": f["category"], "enhancement": bool(enhancement), "author_fallback": author_fallback,
        "message": "; ".join(msg_bits),
        "clients": {
            "fail": [core.label(a, b) for a, b in any_fail],
            "partial": [core.label(a, b) for a, b in partial],
            "collateral": [core.label(a, b) for a, b in collateral],
            "covered_by_fallback": [core.label(a, b) for a, b in covered],
        },
        "client_keys": sorted({f"{a}/{b}" for a, b in list(any_fail) + list(partial) + list(collateral)}),
        "scoped": {core.label(a, b): v for (a, b), v in scoped.items()},
        "notes": {k: v for k, v in notes.items() if k in used_notes},
        "occurrences": [{"line": o["line"], "where": o["where"], "snippet": o["snippet"]} for o in occs[:8]],
        "occurrence_count": len(occs),
        "fallback_detected": fallback,
        "fix": _fix_for(slug),
        "url": f["url"],
    }


def by_notes(by, key):
    for k in "yanu":
        for fam, plat, ver, ns in by.get(k, []):
            if (fam, plat) == key:
                return ns
    return []


def analyze(html, targets, ignore=(), meta=None):
    det = Detector(html)
    mso = det.doc.mso_text()
    issues, safe = [], []
    for slug, occs in det.occ.items():
        if slug in ignore:
            continue
        g = grade_feature(slug, occs, targets, mso, html)
        if g:
            issues.append(g)
        else:
            safe.append(core.features()[slug]["title"])
    import _rules
    for r in _rules.run_rules(det, targets, meta or {}):
        if r["id"] not in ignore:
            issues.append(r)
    issues = _apply_inline_ignores(issues, html)
    issues.sort(key=lambda i: (-SEV_RANK[i["severity"]], i["type"] != "rule", i["title"].lower()))
    counts = {s: sum(1 for i in issues if i["severity"] == s) for s in SEV_RANK}
    return {
        "summary": {"errors": counts["error"], "warnings": counts["warning"], "infos": counts["info"],
                    "size_bytes": len(html.encode("utf-8")), "features_detected": len(det.occ),
                    "targets": len(targets), "has_mso_fallbacks": bool(det.doc.mso_blocks())},
        "issues": issues,
        "safe_features": sorted(safe),
        "_detector": det,
    }


def _apply_inline_ignores(issues, html):
    """<!-- caniemail-ignore: css-gap, img-alt --> anywhere in the HTML suppresses those ids."""
    ids = set()
    for m in re.finditer(r"caniemail-ignore\s*:\s*([^>]*?)-->", html):
        ids |= {x.strip() for x in m.group(1).split(",") if x.strip()}
    return [i for i in issues if i["id"] not in ids]
