"""Lightweight HTML document model + CSS parser for email HTML (stdlib only).

Keeps absolute source offsets and line numbers so findings can point at lines and
autofix can patch the original text without re-serialising (MSO conditional
comments, VML and odd markup survive untouched)."""
import re
from html.parser import HTMLParser

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr", "frame", "keygen"}
MSO_COMMENT = re.compile(r"^\s*\[if\s+[^\]]*mso", re.I)


class Node:
    __slots__ = ("tag", "attrs", "start", "tag_end", "line", "parent", "children", "index")

    def __init__(self, tag, attrs, start, tag_end, line, parent):
        self.tag, self.attrs, self.start, self.tag_end, self.line = tag, attrs, start, tag_end, line
        self.parent, self.children, self.index = parent, [], 0

    def get(self, name, default=None):
        for k, v in self.attrs:
            if k == name:
                return v if v is not None else ""
        return default

    def has(self, name):
        return any(k == name for k, _ in self.attrs)

    def classes(self):
        return set((self.get("class") or "").split())

    def ancestors(self):
        n = self.parent
        while n is not None and n.tag != "#root":
            yield n
            n = n.parent

    def inside(self, tag):
        return any(a.tag == tag for a in self.ancestors())

    def __repr__(self):
        return f"<{self.tag} line {self.line}>"


class Document(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.html = html
        self._line_starts = [0] + [m.end() for m in re.finditer(r"\n", html)]
        self.root = Node("#root", [], 0, 0, 1, None)
        self.stack = [self.root]
        self.nodes = []
        self.comments = []      # (text, line, offset)
        self.decls = []
        self.styles = []        # dict(node, text, offset, line)
        self._style = None
        self.feed(html)
        self.close()
        if self._style:
            self._flush_style()

    # -- position helpers
    def _abs_offset(self):
        line, col = self.getpos()
        return self._line_starts[line - 1] + col

    def line_of(self, offset):
        lo, hi = 0, len(self._line_starts) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if self._line_starts[mid] <= offset:
                lo = mid
            else:
                hi = mid - 1
        return lo + 1

    # -- parser callbacks
    def handle_decl(self, decl):
        self.decls.append(decl)

    def handle_starttag(self, tag, attrs, selfclosing=False):
        start = self._abs_offset()
        text = self.get_starttag_text() or ""
        parent = self.stack[-1]
        node = Node(tag, attrs, start, start + len(text), self.getpos()[0], parent)
        node.index = len(parent.children)
        parent.children.append(node)
        self.nodes.append(node)
        if tag not in VOID and not selfclosing:
            self.stack.append(node)
        if tag == "style" and not selfclosing:
            self._style = {"node": node, "parts": [], "offset": node.tag_end, "line": self.line_of(node.tag_end)}

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs, selfclosing=True)

    def handle_endtag(self, tag):
        if tag == "style" and self._style:
            self._flush_style()
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def _flush_style(self):
        s = self._style
        self._style = None
        self.styles.append({"node": s["node"], "text": "".join(s["parts"]), "offset": s["offset"], "line": s["line"]})

    def handle_data(self, data):
        if self._style is not None:
            self._style["parts"].append(data)

    def handle_comment(self, data):
        self.comments.append((data, self.getpos()[0], self._abs_offset()))

    # -- queries
    def find(self, tag):
        return [n for n in self.nodes if n.tag == tag]

    def mso_blocks(self):
        return [c for c in self.comments if MSO_COMMENT.match(c[0])]

    def mso_text(self):
        return "\n".join(c[0] for c in self.mso_blocks())

    def regular_comments(self):
        return [c for c in self.comments if not re.match(r"\s*(\[if|\[endif|<!\[endif|<!)", c[0], re.I)]


# --------------------------------------------------------------------------- CSS

class Decl:
    __slots__ = ("prop", "value", "important", "line", "start", "end", "raw")

    def __init__(self, prop, value, important, line, start, end, raw):
        self.prop, self.value, self.important = prop, value, important
        self.line, self.start, self.end, self.raw = line, start, end, raw

    def __repr__(self):
        return f"{self.prop}: {self.value}{' !important' if self.important else ''}"


class Rule:
    """selector=None for at-rule statements/blocks. parents = enclosing at-rule preludes."""
    __slots__ = ("kind", "selector", "decls", "line", "start", "end", "parents", "name", "prelude", "children")

    def __init__(self, kind, line, start, parents):
        self.kind, self.line, self.start, self.end, self.parents = kind, line, start, start, parents
        self.selector, self.decls, self.name, self.prelude, self.children = None, [], None, None, []


def blank_comments(css):
    """Replace /* */ comments with spaces (keeping newlines) so offsets stay valid."""
    return re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), css, flags=re.S)


def split_top(s, sep):
    """Split on sep outside of quotes and parentheses; yields (piece, start_offset)."""
    out, depth, quote, start = [], 0, None, 0
    for i, ch in enumerate(s):
        if quote:
            if ch == quote and s[i - 1] != "\\":
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(depth - 1, 0)
        elif ch == sep and depth == 0:
            out.append((s[start:i], start))
            start = i + 1
    out.append((s[start:], start))
    return out


def parse_decls(text, base_offset=0, base_line=1, full_text=None):
    decls = []
    for piece, off in split_top(text, ";"):
        if ":" not in piece or not piece.strip():
            continue
        prop, _, value = piece.partition(":")
        if not re.fullmatch(r"\s*-{0,2}[A-Za-z_][\w-]*\s*", prop):
            continue
        value = value.strip()
        important = False
        m = re.search(r"\s*!\s*important\s*$", value, re.I)
        if m:
            important = True
            value = value[:m.start()].rstrip()
        lead = len(piece) - len(piece.lstrip())
        start = base_offset + off + lead
        line = base_line + text[:off + lead].count("\n")
        decls.append(Decl(prop.strip().lower(), value, important, line, start, base_offset + off + len(piece), piece.strip()))
    return decls


def _match_brace(css, i):
    """css[i] == '{' -> index of matching '}' (or len)."""
    depth, quote = 0, None
    for j in range(i, len(css)):
        ch = css[j]
        if quote:
            if ch == quote and css[j - 1] != "\\":
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return j
    return len(css)


BLOCK_AT = {"media", "supports", "document", "container", "layer", "-moz-document"}


def parse_css(css, base_offset=0, base_line=1, parents=()):
    """Return flat list of Rule objects (style rules + at-rules), nested rules flattened
    with their `parents` chain. Comments must already be blanked for exact parsing."""
    clean = blank_comments(css)
    rules, i, n = [], 0, len(clean)
    while i < n:
        while i < n and clean[i] in " \t\r\n;":
            i += 1
        if i >= n:
            break
        line = base_line + clean[:i].count("\n")
        if clean[i] == "}":
            i += 1
            continue
        if clean[i] == "@":
            m = re.match(r"@([\w-]+)", clean[i:])
            name = m.group(1).lower() if m else ""
            j = i + (m.end() if m else 1)
            k = j
            while k < n and clean[k] not in "{;":
                k += 1
            r = Rule("at", line, base_offset + i, list(parents))
            r.name, r.prelude = name, clean[j:k].strip()
            if k >= n or clean[k] == ";":
                r.end = base_offset + min(k + 1, n)
                rules.append(r)
                i = k + 1
                continue
            close = _match_brace(clean, k)
            r.end = base_offset + close + 1
            inner = clean[k + 1:close]
            inner_line = base_line + clean[:k + 1].count("\n")
            if name in BLOCK_AT:
                r.children = parse_css(inner, base_offset + k + 1, inner_line, tuple(parents) + (f"@{name} {r.prelude}",))
                rules.append(r)
                rules.extend(r.children)
            elif name in ("font-face", "page", "viewport", "-ms-viewport", "counter-style", "property"):
                r.decls = parse_decls(inner, base_offset + k + 1, inner_line)
                rules.append(r)
            else:  # keyframes etc.: keep raw, parse inner decls for feature detection
                r.decls = [d for sub in re.finditer(r"\{([^{}]*)\}", inner)
                           for d in parse_decls(sub.group(1), base_offset + k + 1 + sub.start(1),
                                                inner_line + inner[:sub.start(1)].count("\n"))]
                rules.append(r)
            i = close + 1
            continue
        k = i
        while k < n and clean[k] not in "{}":
            k += 1
        if k >= n or clean[k] == "}":
            i = k + 1
            continue
        close = _match_brace(clean, k)
        r = Rule("style", line, base_offset + i, list(parents))
        r.selector = re.sub(r"\s+", " ", clean[i:k].strip())
        body = clean[k + 1:close]
        nested = "{" in body
        flat_body = re.sub(r"[^;{}]*\{[^{}]*\}", lambda mm: " " * len(mm.group(0)), body) if nested else body
        r.decls = parse_decls(flat_body, base_offset + k + 1, base_line + clean[:k + 1].count("\n"))
        r.name = "nested" if nested else None
        r.end = base_offset + close + 1
        rules.append(r)
        i = close + 1
    return rules


# --------------------------------------------------------------------------- selectors

_COMPOUND = re.compile(r"""
    (?P<tag>\*|[a-zA-Z][\w-]*)?
    (?P<rest>(?:\#[\w-]+|\.[\w-]+|\[[^\]]+\])*)
    $""", re.X)


def parse_selector(sel):
    """Parse a simple selector (type/class/id/attr, descendant ' ' and child '>')
    into [(combinator, compound)], or None if it uses anything else (pseudo, +, ~)."""
    sel = sel.strip()
    if not sel or re.search(r"[:+~]|\\", sel):
        return None
    tokens = re.findall(r"\s*>\s*|\s+|[^\s>]+", sel)
    parts, comb = [], " "
    for t in tokens:
        if t.strip() == ">":
            comb = ">"
            continue
        if not t.strip():
            if comb != ">":
                comb = " "
            continue
        m = _COMPOUND.match(t)
        if not m or not t:
            return None
        comp = {"tag": (m.group("tag") or "*").lower(), "ids": [], "classes": [], "attrs": []}
        for part in re.findall(r"\#[\w-]+|\.[\w-]+|\[[^\]]+\]", m.group("rest") or ""):
            if part[0] == "#":
                comp["ids"].append(part[1:])
            elif part[0] == ".":
                comp["classes"].append(part[1:])
            else:
                am = re.fullmatch(r"\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*[\"']?([^\"'\]]*)[\"']?\s*)?\]", part)
                if not am:
                    return None
                comp["attrs"].append((am.group(1).lower(), am.group(2), am.group(3)))
        parts.append((comb, comp))
        comb = " "
    return parts or None


def specificity(parsed):
    a = sum(len(c["ids"]) for _, c in parsed)
    b = sum(len(c["classes"]) + len(c["attrs"]) for _, c in parsed)
    c = sum(1 for _, comp in parsed if comp["tag"] != "*")
    return (a, b, c)


def _match_compound(node, comp):
    if comp["tag"] != "*" and node.tag != comp["tag"]:
        return False
    if comp["ids"] and node.get("id") not in comp["ids"]:
        return False
    if comp["classes"] and not set(comp["classes"]) <= node.classes():
        return False
    for name, op, val in comp["attrs"]:
        v = node.get(name)
        if v is None:
            return False
        if op == "=" and v != val:
            return False
        if op == "~=" and val not in v.split():
            return False
        if op == "^=" and not v.startswith(val):
            return False
        if op == "$=" and not v.endswith(val):
            return False
        if op == "*=" and val not in v:
            return False
        if op == "|=" and not (v == val or v.startswith(val + "-")):
            return False
    return True


def matches(node, parsed):
    """Right-to-left match of a parsed selector against a node."""
    def rec(n, idx):
        comb, comp = parsed[idx]
        if not _match_compound(n, comp):
            return False
        if idx == 0:
            return True
        prev_comb = parsed[idx][0]
        if prev_comb == ">":
            p = n.parent
            return p is not None and p.tag != "#root" and rec(p, idx - 1)
        for anc in n.ancestors():
            if rec(anc, idx - 1):
                return True
        return False
    return rec(node, len(parsed) - 1)


def selector_subject_tag(sel):
    """Best-effort element type of the selector's subject (e.g. 'td' for '.x td'), else None."""
    last = re.split(r"[\s>+~]+", sel.strip())[-1] if sel.strip() else ""
    m = re.match(r"([a-zA-Z][\w-]*)", last)
    return m.group(1).lower() if m else None
