#!/usr/bin/env python3
"""Automatically rewrite email HTML into its most compatible form, then re-lint.

Usage:
  autofix.py email.html                    # writes email.fixed.html, prints what changed + remaining issues
  autofix.py email.html -o out.html
  autofix.py email.html --in-place
  autofix.py email.mjml -o email.html      # compiles MJML first (fix the MJML source too!)
  autofix.py email.html --only colors,units --json
  autofix.py email.html --tables           # also reset layout tables (role/cellpadding/cellspacing/border)

Steps (all on by default except --tables; choose with --only / --skip):
  comments  strip CSS comments (some clients drop the whole rule/style attribute)
  colors    rgb()/hsl()/oklch()/lab()/lch()/hwb() -> hex; translucent colours get a blended hex fallback
            declared first; space-separated syntax rewritten (Gmail drops the whole <style> for it)
  units     rem -> px (16px base)
  vars      resolve var(--x) to literal values and drop custom property declarations
  calc      evaluate simple calc() with a single unit
  important normalise to lowercase ' !important'
  inline    inline <style> rules into style="" (keeps @media, pseudo-classes, body/html rules and
            unmatched rules in <style>)
  head      move <style> out of <body>; add charset, viewport, x-apple-disable-message-reformatting,
            Office PixelsPerInch settings; add xmlns:v/xmlns:o when VML/Office XML is present
  images    add width="" attribute to <img> from px width/max-width (Outlook ignores CSS width)
  outlook   mso-hide:all next to inline display:none; mso-line-height-rule:exactly before px line-height
  tables    (opt-in) role="presentation" cellpadding="0" cellspacing="0" border="0" on tables missing them

What it can't do safely (reported as remaining issues with fixes): convert flex/grid layouts to tables,
generate VML backgrounds/buttons, replace SVG/WebP/video assets, rewrite forms.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core as core  # noqa: E402
import _colors  # noqa: E402
from _doc import Document, parse_css, parse_decls, parse_selector, specificity, matches, split_top  # noqa: E402

ALL_STEPS = ["comments", "colors", "units", "vars", "calc", "important", "inline", "head", "images", "outlook"]
OPT_IN = ["tables"]
COLOR_PROPS_WITH_FALLBACK = re.compile(r"^(color|background|background-color|border(-(top|right|bottom|left))?(-color)?|outline(-color)?)$")
STYLE_ATTR = re.compile(r"""(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')""", re.I)


class Fixer:
    def __init__(self, html, steps):
        self.html = html
        self.steps = steps
        self.changes = {}
        self.notes = []

    def log(self, step, n=1):
        if n:
            self.changes[step] = self.changes.get(step, 0) + n

    # ------------------------------------------------------------------ CSS value transforms
    def collect_vars(self):
        doc = Document(self.html)
        var_map = {}
        texts = [s["text"] for s in doc.styles] + [n.get("style") or "" for n in doc.nodes]
        for t in texts:
            for m in re.finditer(r"(--[\w-]+)\s*:\s*([^;{}]+)", t):
                var_map[m.group(1)] = re.sub(r"\s*!\s*important\s*$", "", m.group(2).strip(), flags=re.I)
        self.var_map = var_map

    def fix_value(self, prop, value):
        v = value
        if "vars" in self.steps and "var(" in v:
            for _ in range(6):
                nv = re.sub(r"var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)",
                            lambda m: self.var_map.get(m.group(1), (m.group(2) or "").strip() or m.group(0)), v)
                if nv == v:
                    break
                v = nv
            if v != value:
                self.log("vars")
            if "var(" in v:
                self.notes.append(f"unresolved CSS variable in '{prop}: {value}'")
        if "units" in self.steps and re.search(r"\d(rem)\b", v):
            v2 = re.sub(r"(-?\d*\.?\d+)rem\b", lambda m: _fmt_px(float(m.group(1)) * 16), v)
            if v2 != v:
                self.log("units", len(re.findall(r"\drem\b", v)))
                v = v2
        if "calc" in self.steps and "calc(" in v:
            v2 = re.sub(r"calc\(((?:[^()]|\([^()]*\))*)\)", _eval_calc, v)
            if v2 != v:
                self.log("calc")
                v = v2
        return v

    def fix_colors(self, prop, value):
        """-> (value_for_old_clients or None, modern_value)"""
        if "colors" not in self.steps or not _colors.FUNC.search(value):
            return None, value
        translucent = False

        def opaque(m):
            nonlocal translucent
            p = _colors.parse(m.group(1), m.group(2))
            if not p:
                return m.group(0)
            r, g, b, a, ws = p
            if a >= 0.999:
                return _colors.to_hex(r, g, b)
            translucent = True
            return _colors.to_hex(*_colors.blend_white(r, g, b, a))

        def legacy(m):
            p = _colors.parse(m.group(1), m.group(2))
            if not p:
                return m.group(0)
            r, g, b, a, ws = p
            return _colors.to_hex(r, g, b) if a >= 0.999 else _colors.legacy_rgba(r, g, b, a)

        solid = _colors.FUNC.sub(opaque, value)
        modern = _colors.FUNC.sub(legacy, value)
        if not translucent:
            self.log("colors")
            return None, solid
        self.log("colors")
        if COLOR_PROPS_WITH_FALLBACK.match(prop):
            return solid, modern   # hex fallback first, then rgba for capable clients
        return None, modern

    def fix_decl_block(self, text, inline=False):
        """Rewrite a declaration list (no braces)."""
        out = []
        changed = False
        for piece, _ in split_top(text, ";"):
            if not piece.strip():
                continue
            if ":" not in piece:
                out.append(piece.strip())
                continue
            prop, _, value = piece.partition(":")
            prop_s = prop.strip()
            prop_l = prop_s.lower()
            val = value.strip()
            imp = ""
            m = re.search(r"\s*!\s*important\s*$", val, re.I)
            if m:
                imp = " !important"
                if "important" in self.steps and m.group(0) != " !important":
                    self.log("important")
                    changed = True
                elif "important" not in self.steps:
                    imp = m.group(0)
                val = val[:m.start()].rstrip()
            if prop_l.startswith("--") and "vars" in self.steps:
                changed = True
                continue
            new_val = self.fix_value(prop_l, val)
            fallback, new_val = self.fix_colors(prop_l, new_val)
            if fallback:
                out.append(f"{prop_s}:{fallback}{imp}")
            if new_val != val or fallback:
                changed = True
            out.append(f"{prop_s}:{new_val}{imp}" if (changed or new_val != val) else piece.strip())
        if not changed and not ("comments" in self.steps and "/*" in text):
            return text
        return "; ".join(out) + (";" if not inline else "")

    def fix_stylesheet(self, css):
        if "comments" in self.steps and "/*" in css:
            self.log("comments", css.count("/*"))
            css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        css = re.sub(r"\{([^{}]*)\}", lambda m: "{" + self.fix_decl_block(m.group(1)) + "}", css)
        # drop rules emptied by variable removal, e.g. ":root {;}"
        return re.sub(r"(^|[}\n])[ \t]*[^{}@;\n]+\{\s*;?\s*\}[ \t]*\n?", r"\1", css)

    def fix_inline_style(self, style):
        if "comments" in self.steps and "/*" in style:
            self.log("comments", style.count("/*"))
            style = re.sub(r"/\*.*?\*/", "", style, flags=re.S)
        return self.fix_decl_block(style, inline=True)

    # ------------------------------------------------------------------ phase 1: CSS rewrite
    def phase_css(self):
        self.collect_vars()
        doc = Document(self.html)
        edits = []
        for s in doc.styles:
            new = self.fix_stylesheet(s["text"])
            if new != s["text"]:
                edits.append((s["offset"], s["offset"] + len(s["text"]), new))
        for n in doc.nodes:
            tag_text = self.html[n.start:n.tag_end]
            m = STYLE_ATTR.search(tag_text)
            if not m:
                continue
            raw = m.group(3) if m.group(3) is not None else m.group(4)
            new = self.fix_inline_style(raw)
            if new != raw:
                q = '"' if m.group(3) is not None else "'"
                new = new.replace(q, "'" if q == '"' else '"')
                edits.append((n.start + m.start(2), n.start + m.end(2), f"{q}{new}{q}"))
        self.html = apply_edits(self.html, edits)

    # ------------------------------------------------------------------ phase 2: inline
    def phase_inline(self):
        doc = Document(self.html)
        per_node = {}
        removals = []
        order = 0
        body_nodes = [n for n in doc.nodes if n.tag not in ("html", "head", "meta", "title", "style", "link", "base")
                      and not n.inside("head")]
        for s in doc.styles:
            rules = parse_css(s["text"], s["offset"], s["line"])
            for r in rules:
                if r.kind != "style" or r.parents or not r.decls or r.name == "nested":
                    continue
                parts = [p.strip() for p in r.selector.split(",")]
                keep = False
                for part in parts:
                    order += 1
                    if re.search(r"(^|[\s>+~,])(body|html|:root)\b", part):
                        keep = True
                        continue
                    parsed = parse_selector(part)
                    if parsed and len(parsed) == 1 and parsed[0][1]["tag"] == "*" and not (
                            parsed[0][1]["ids"] or parsed[0][1]["classes"] or parsed[0][1]["attrs"]):
                        parsed = None   # don't stamp `* {}` onto every element
                    if not parsed:
                        keep = True
                        continue
                    hit = False
                    for node in body_nodes:
                        if matches(node, parsed):
                            hit = True
                            per_node.setdefault(id(node), (node, []))[1].append((specificity(parsed), order, r.decls))
                    if not hit:
                        keep = True
                if not keep:
                    removals.append((r.start, r.end, ""))
        if not per_node:
            return
        edits = []
        n_inlined = 0
        for node, entries in per_node.values():
            entries.sort(key=lambda e: (e[0], e[1]))
            groups = []  # (precedence_bucket, [(prop, value)])
            for spec, o, decls in entries:
                normal = [(d.prop, d.value) for d in decls if not d.important]
                imp = [(d.prop, d.value) for d in decls if d.important]
                groups.append((0, normal))
                groups.append((2, imp))
            tag_text = self.html[node.start:node.tag_end]
            m = STYLE_ATTR.search(tag_text)
            existing = m.group(3) if (m and m.group(3) is not None) else (m.group(4) if m else "")
            groups.append((1, [(d.prop, d.value) for d in parse_decls(existing or "")]))
            groups.sort(key=lambda g: g[0])   # stable: rule order kept inside bucket
            final = {}
            for _, decls in groups:
                byprop = {}
                for p, v in decls:
                    byprop.setdefault(p, []).append(v)
                for p, vals in byprop.items():
                    final.pop(p, None)
                    final[p] = vals
            style = "; ".join(f"{p}:{v}" for p, vals in final.items() for v in vals).replace('"', "'")
            if m:
                new_tag = tag_text[:m.start(2)] + f'"{style}"' + tag_text[m.end(2):]
            else:
                new_tag = insert_attr(tag_text, "style", style)
            if new_tag != tag_text:
                edits.append((node.start, node.tag_end, new_tag))
                n_inlined += 1
        self.log("inline", n_inlined)
        self.html = apply_edits(self.html, edits + removals)
        # drop <style> elements that are now empty
        self.html, k = re.subn(r"<style[^>]*>\s*</style>\s*", "", self.html)

    # ------------------------------------------------------------------ phase 3: structure
    def phase_structure(self):
        doc = Document(self.html)
        edits = []
        heads = doc.find("head")
        head = heads[0] if heads else None
        html_nodes = doc.find("html")
        inserts = []
        if "head" in self.steps:
            body_styles = [s for s in doc.styles if s["node"].inside("body")]
            if body_styles and head:
                for s in body_styles:
                    end = self.html.find("</style>", s["offset"])
                    end = end + len("</style>") if end != -1 else s["offset"] + len(s["text"])
                    block = self.html[s["node"].start:end]
                    edits.append((s["node"].start, end, ""))
                    inserts.append(block)
                self.log("head", len(body_styles))
            if head:
                metas = doc.find("meta")
                if not any(m.get("charset") is not None or "charset" in (m.get("content") or "").lower() for m in metas):
                    inserts.insert(0, '<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">')
                    self.log("head")
                if not any((m.get("name") or "").lower() == "viewport" for m in metas):
                    inserts.append('<meta name="viewport" content="width=device-width, initial-scale=1">')
                    self.log("head")
                if not any((m.get("name") or "").lower() == "x-apple-disable-message-reformatting" for m in metas):
                    inserts.append('<meta name="x-apple-disable-message-reformatting">')
                    self.log("head")
                if "PixelsPerInch" not in self.html:
                    inserts.append("<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/>"
                                   "<o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->")
                    self.log("head")
                if inserts:
                    edits.append((head.tag_end, head.tag_end, "\n" + "\n".join(inserts)))
            elif doc.nodes:
                self.notes.append("no <head>: skipped meta/Office settings (is this a fragment?)")
            if html_nodes:
                h = html_nodes[0]
                tag_text = self.html[h.start:h.tag_end]
                new_tag = tag_text
                uses_office = "<o:" in self.html or any("o:" in i for i in inserts)
                if ("<v:" in self.html or uses_office) and not h.has("xmlns:v"):
                    new_tag = insert_attr(new_tag, "xmlns:v", "urn:schemas-microsoft-com:vml")
                if uses_office and not h.has("xmlns:o"):
                    new_tag = insert_attr(new_tag, "xmlns:o", "urn:schemas-microsoft-com:office:office")
                if new_tag != tag_text:
                    edits.append((h.start, h.tag_end, new_tag))
                    self.log("head")
        for n in doc.nodes:
            tag_text = self.html[n.start:n.tag_end]
            new_tag = tag_text
            style = n.get("style") or ""
            if "images" in self.steps and n.tag == "img" and not n.has("width"):
                w = None
                m = re.search(r"(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px", style)
                if m:
                    w = m.group(1)
                else:
                    m = re.search(r"max-width\s*:\s*(\d+(?:\.\d+)?)px", style)
                    if m:
                        w = m.group(1)
                if w:
                    new_tag = insert_attr(new_tag, "width", str(int(float(w))))
                    self.log("images")
                else:
                    self.notes.append(f"line {n.line}: <img> without width attribute and no px width to copy; add width=\"N\" (pixel width shown)")
            if "outlook" in self.steps and style:
                new_style = style
                if re.search(r"display\s*:\s*none", style) and "mso-hide" not in style:
                    new_style = new_style.rstrip("; ") + "; mso-hide:all"
                if re.search(r"line-height\s*:\s*[\d.]+(px|pt)", style) and "mso-line-height-rule" not in style:
                    new_style = "mso-line-height-rule:exactly; " + new_style
                if new_style != style:
                    m = STYLE_ATTR.search(new_tag)
                    if m:
                        q = '"' if m.group(3) is not None else "'"
                        new_tag = new_tag[:m.start(2)] + q + new_style.replace(q, "'" if q == '"' else '"') + q + new_tag[m.end(2):]
                        self.log("outlook")
            if "tables" in self.steps and n.tag == "table":
                for attr, val in (("role", "presentation"), ("cellpadding", "0"), ("cellspacing", "0"), ("border", "0")):
                    if not n.has(attr):
                        new_tag = insert_attr(new_tag, attr, val)
                        self.log("tables")
            if new_tag != tag_text:
                edits.append((n.start, n.tag_end, new_tag))
        self.html = apply_edits(self.html, edits)

    def run(self):
        if any(s in self.steps for s in ("comments", "colors", "units", "vars", "calc", "important")):
            self.phase_css()
        if "inline" in self.steps:
            self.phase_inline()
        if any(s in self.steps for s in ("head", "images", "outlook", "tables")):
            self.phase_structure()
        return self.html


# ---------------------------------------------------------------------- helpers

def _fmt_px(x):
    return (f"{x:.2f}".rstrip("0").rstrip(".") or "0") + "px"


def _eval_calc(m):
    expr = m.group(1)
    units = set(re.findall(r"\d(px|%|em|rem|pt|vw|vh)\b", expr))
    if len(units) > 1:
        return m.group(0)
    unit = units.pop() if units else ""
    bare = re.sub(r"(\d)(px|%|em|rem|pt|vw|vh)\b", r"\1", expr)
    if not re.fullmatch(r"[\d.\s+\-*/()]+", bare):
        return m.group(0)
    try:
        val = eval(bare, {"__builtins__": {}}, {})  # only digits/operators reach here
    except Exception:
        return m.group(0)
    return (f"{val:.4f}".rstrip("0").rstrip(".") or "0") + unit


def insert_attr(tag_text, name, value):
    value = value.replace('"', "&quot;")
    if tag_text.endswith("/>"):
        return tag_text[:-2].rstrip() + f' {name}="{value}" />'
    return tag_text[:-1].rstrip() + f' {name}="{value}">'


def apply_edits(text, edits):
    for start, end, rep in sorted(edits, key=lambda e: (e[0], e[1]), reverse=True):
        text = text[:start] + rep + text[end:]
    return text


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("-o", "--output")
    ap.add_argument("--in-place", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--skip", default="")
    ap.add_argument("--tables", action="store_true")
    ap.add_argument("--clients", default="all", help="clients used for the before/after lint")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="don't write, just report")
    a = ap.parse_args(argv)

    steps = [s.strip() for s in a.only.split(",") if s.strip()] or list(ALL_STEPS)
    steps = [s for s in steps if s not in {x.strip() for x in a.skip.split(",")}]
    if a.tables and "tables" not in steps:
        steps.append("tables")
    bad = [s for s in steps if s not in ALL_STEPS + OPT_IN]
    if bad:
        print(f"unknown step(s): {', '.join(bad)}", file=sys.stderr)
        return 2

    html, meta = core.load_input(a.file)
    import lint
    from _analyze import analyze
    targets = core.resolve_clients(a.clients)
    before = analyze(html, targets)["summary"]
    fx = Fixer(html, steps)
    fixed = fx.run()
    after_rep = analyze(fixed, targets)
    after = after_rep["summary"]

    out_path = None
    if not a.dry_run:
        if a.in_place and meta["source"] == "html" and a.file != "-":
            out_path = a.file
        elif a.output:
            out_path = a.output
        elif a.file != "-":
            stem = re.sub(r"\.(html?|mjml)$", "", a.file)
            out_path = stem + ".fixed.html"
        if out_path:
            with open(out_path, "w", encoding="utf-8", newline="") as f:  # keep \n on Windows too
                f.write(fixed)
        else:
            sys.stdout.write(fixed)
            return 0

    remaining = [i for i in after_rep["issues"] if i["severity"] in ("error", "warning")]
    if a.json:
        print(json.dumps({"output": out_path, "steps": steps, "changes": fx.changes, "notes": fx.notes,
                          "before": {k: before[k] for k in ("errors", "warnings", "infos", "size_bytes")},
                          "after": {k: after[k] for k in ("errors", "warnings", "infos", "size_bytes")},
                          "remaining": [{k: i[k] for k in ("severity", "id", "title", "message", "fix", "occurrences")}
                                        for i in remaining]}, indent=1, ensure_ascii=False))
    else:
        print(f"autofix -> {out_path or '(dry run)'}")
        print("changes: " + (", ".join(f"{k}={v}" for k, v in fx.changes.items()) or "none"))
        print(f"before: {before['errors']} errors, {before['warnings']} warnings ({before['size_bytes']/1024:.1f} KB)")
        print(f"after:  {after['errors']} errors, {after['warnings']} warnings ({after['size_bytes']/1024:.1f} KB)")
        for n in fx.notes[:15]:
            print(f"note: {n}")
        if meta["source"] == "mjml":
            print("note: input was MJML; the fixed file is compiled HTML. Apply the same changes in the .mjml source.")
        if remaining:
            print("\nNeeds manual fixes (see references/fixes.md):")
            for i in remaining:
                lines = sorted({o['line'] for o in i['occurrences'] if o.get('line')})
                print(f"- {i['severity'].upper()} [{i['id']}] {i['title']}" + (f" (line {', '.join(map(str, lines[:5]))})" if lines else ""))
                if i.get("fix"):
                    print(f"    fix: {i['fix']}")
    return 1 if after["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
