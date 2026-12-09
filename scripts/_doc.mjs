// Lightweight HTML document model + CSS parser for email HTML. Node port of _doc.py.
//
// Keeps absolute source offsets and line numbers so findings can point at lines and
// autofix can patch the original text without re-serialising (MSO conditional
// comments, VML and odd markup survive untouched). The tokenizer reproduces Python's
// html.parser.HTMLParser (3.13+) so both ports see exactly the same tags/attrs/comments.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { splitWs, strip } from "./_py.mjs";

export const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
  "source", "track", "wbr", "frame", "keygen"]);
const MSO_COMMENT = /^\s*\[if\s+[^\]]*mso/i;

// ---------------------------------------------------------------- entities (html.unescape)

let HTML5 = null;
function html5() {
  if (!HTML5) {
    const p = fileURLToPath(new URL("./_entities.json", import.meta.url));
    HTML5 = new Map(Object.entries(JSON.parse(readFileSync(p, "utf8"))));
  }
  return HTML5;
}

const INVALID_CHARREFS = new Map([[0x00, "�"], [0x0d, "\r"], [0x80, "€"], [0x81, "\x81"], [0x82, "‚"],
  [0x83, "ƒ"], [0x84, "„"], [0x85, "…"], [0x86, "†"], [0x87, "‡"], [0x88, "ˆ"],
  [0x89, "‰"], [0x8a, "Š"], [0x8b, "‹"], [0x8c, "Œ"], [0x8d, "\x8d"], [0x8e, "Ž"],
  [0x8f, "\x8f"], [0x90, "\x90"], [0x91, "‘"], [0x92, "’"], [0x93, "“"], [0x94, "”"],
  [0x95, "•"], [0x96, "–"], [0x97, "—"], [0x98, "˜"], [0x99, "™"], [0x9a, "š"],
  [0x9b, "›"], [0x9c, "œ"], [0x9d, "\x9d"], [0x9e, "ž"], [0x9f, "Ÿ"]]);

function invalidCodepoint(n) {
  return (n >= 0x1 && n <= 0x8) || (n >= 0xe && n <= 0x1f) || (n >= 0x7f && n <= 0x9f) ||
    (n >= 0xfdd0 && n <= 0xfdef) || n === 0xb || (n & 0xfffe) === 0xfffe;
}

function replaceCharref(s) {
  if (s[0] === "#") {
    const num = /[xX]/.test(s[1]) ? parseInt(s.slice(2).replace(/;+$/, ""), 16) : parseInt(s.slice(1).replace(/;+$/, ""), 10);
    if (INVALID_CHARREFS.has(num)) return INVALID_CHARREFS.get(num);
    if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return "�";
    if (invalidCodepoint(num)) return "";
    return String.fromCodePoint(num);
  }
  const t = html5();
  if (t.has(s)) return t.get(s);
  const cps = Array.from(s);
  for (let x = cps.length - 1; x > 1; x--) {
    const pre = cps.slice(0, x).join("");
    if (t.has(pre)) return t.get(pre) + cps.slice(x).join("");
  }
  return "&" + s;
}

/** Python html.unescape(). */
export function unescape(s) {
  if (!s.includes("&")) return s;
  return s.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/gu, (_, g) => replaceCharref(g));
}

function unescapeAttr(s) {
  return s.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*)[;=]?/g, (ref) => {
    if (ref.startsWith("&#")) return unescape(ref);
    if (!ref.endsWith("=") && html5().has(ref.slice(1))) return unescape(ref);
    return ref;
  });
}

// ---------------------------------------------------------------- tokenizer (html.parser)

const S = String.raw`\t\n\r\f `; // HTML whitespace
const LOCATETAGEND = new RegExp(
  String.raw`[a-zA-Z][^${S}/>]*[${S}/]*(?:(?<=['"${S}/])[^${S}/>][^${S}/=>]*(?:[${S}]*=[${S}]*(?:'[^']*'|"[^"]*"|(?!['"])[^>${S}]*))?[${S}/]*)*>?`, "y");
const TAGFIND = new RegExp(String.raw`([a-zA-Z][^${S}/>]*)(?:[${S}]|/(?!>))*`, "y");
const ATTRFIND = new RegExp(
  String.raw`((?<=['"${S}/])[^${S}/>][^${S}/=>]*)([${S}]*=[${S}]*('[^']*'|"[^"]*"|(?!['"])[^>${S}]*))?(?:[${S}]|/(?!>))*`, "y");
const CDATA_CONTENT = new Set(["script", "style", "xmp", "iframe", "noembed", "noframes"]);
const RCDATA_CONTENT = new Set(["textarea", "title"]);

const sticky = (re, s, i) => {
  re.lastIndex = i;
  return re.exec(s);
};

/**
 * Tokenize like Python's HTMLParser(convert_charrefs=True) fed the whole string then closed.
 * Handler: starttag(tag, attrs, start, text, selfclosing), endtag(tag), data(text),
 * comment(text, offset), decl(text).
 */
function tokenize(raw, h) {
  const n = raw.length;
  let i = 0;
  let cdata = null; // current raw-text element
  let escapable = true;
  const data = (s) => h.data(s);

  const parseComment = (k) => {
    const abrupt = /-?>/y;
    abrupt.lastIndex = k + 4;
    let m = abrupt.exec(raw);
    let start;
    let end;
    if (m) {
      start = m.index;
      end = abrupt.lastIndex;
    } else {
      const close = /--!?>/g;
      close.lastIndex = k + 4;
      m = close.exec(raw);
      if (!m) return -1;
      start = m.index;
      end = close.lastIndex;
    }
    h.comment(raw.slice(k + 4, start), k);
    return end;
  };
  const parseBogus = (k) => {
    const pos = raw.indexOf(">", k + 2);
    if (pos === -1) return -1;
    h.comment(raw.slice(k + 2, pos), k);
    return pos + 1;
  };
  const parseDeclaration = (k) => {
    if (raw.startsWith("<!--", k)) return parseComment(k);
    if (raw.startsWith("<![CDATA[", k)) {
      const j = raw.indexOf("]]>", k + 9);
      if (j < 0) return -1;
      return j + 3; // unknown_decl: ignored
    }
    if (raw.slice(k, k + 9).toLowerCase() === "<!doctype") {
      const gt = raw.indexOf(">", k + 9);
      if (gt === -1) return -1;
      h.decl(raw.slice(k + 2, gt));
      return gt + 1;
    }
    return parseBogus(k);
  };
  const parseStarttag = (k) => {
    const lm = sticky(LOCATETAGEND, raw, k + 1);
    const endpos = LOCATETAGEND.lastIndex;
    if (!lm || raw[endpos - 1] !== ">") return -1;
    const text = raw.slice(k, endpos);
    const tm = sticky(TAGFIND, raw, k + 1);
    let p = TAGFIND.lastIndex;
    const tag = tm[1].toLowerCase();
    const attrs = [];
    while (p < endpos) {
      const m = sticky(ATTRFIND, raw, p);
      if (!m || ATTRFIND.lastIndex === p) break;
      let value = m[3];
      if (!m[2]) value = null;
      else if ((value[0] === "'" && value.endsWith("'") && value.length >= 1) ||
               (value[0] === '"' && value.endsWith('"') && value.length >= 1)) value = value.slice(1, -1);
      if (value) value = unescapeAttr(value);
      attrs.push([m[1].toLowerCase(), value]);
      p = ATTRFIND.lastIndex;
    }
    const end = strip(raw.slice(p, endpos));
    if (end !== ">" && end !== "/>") {
      data(raw.slice(k, endpos));
      return endpos;
    }
    if (end.endsWith("/>")) {
      h.starttag(tag, attrs, k, text, true);
    } else {
      h.starttag(tag, attrs, k, text, false);
      if (CDATA_CONTENT.has(tag) || tag === "plaintext") {
        cdata = tag;
        escapable = false;
      } else if (RCDATA_CONTENT.has(tag)) {
        cdata = tag;
        escapable = true;
      }
    }
    return endpos;
  };
  const parseEndtag = (k) => {
    if (raw.indexOf(">", k + 2) < 0) return -1;
    if (!/[a-zA-Z]/.test(raw[k + 2] || "")) {
      if (raw[k + 2] === ">") return k + 3;
      return parseBogus(k);
    }
    sticky(LOCATETAGEND, raw, k + 2);
    const j = LOCATETAGEND.lastIndex;
    if (raw[j - 1] !== ">") return -1;
    const tm = sticky(TAGFIND, raw, k + 2);
    h.endtag(tm[1].toLowerCase());
    cdata = null;
    escapable = true;
    return j;
  };

  while (i < n) {
    let j;
    if (!cdata) {
      j = raw.indexOf("<", i);
      if (j < 0) j = n;
    } else if (cdata === "plaintext") {
      j = n;
    } else {
      const re = new RegExp(`</${cdata}(?=[\\t\\n\\r\\f />])`, "ig");
      re.lastIndex = i;
      const m = re.exec(raw);
      if (!m) break;
      j = m.index;
    }
    if (i < j) data(escapable ? unescape(raw.slice(i, j)) : raw.slice(i, j));
    i = j;
    if (i === n) break;
    // raw[i] === "<"
    let k;
    if (/[a-zA-Z]/.test(raw[i + 1] || "")) k = parseStarttag(i);
    else if (raw.startsWith("</", i)) k = parseEndtag(i);
    else if (raw.startsWith("<!--", i)) k = parseComment(i);
    else if (raw.startsWith("<?", i)) {
      const gt = raw.indexOf(">", i + 2);
      k = gt === -1 ? -1 : gt + 1;
    } else if (raw.startsWith("<!", i)) k = parseDeclaration(i);
    else {
      data("<");
      k = i + 1;
    }
    if (k < 0) {
      // EOF inside a construct (close() semantics)
      if (/[a-zA-Z]/.test(raw[i + 1] || "")) {
        // unterminated start tag: dropped
      } else if (raw.startsWith("</", i)) {
        if (i + 2 === n) data("</");
        else if (/[a-zA-Z]/.test(raw[i + 2] || "")) {
          // dropped
        } else h.comment(raw.slice(i + 2), i);
      } else if (raw.startsWith("<!--", i)) {
        let e = n;
        for (const suf of ["--!", "--", "-"]) {
          if (raw.endsWith(suf) && n - suf.length >= i + 4) {
            e -= suf.length;
            break;
          }
        }
        h.comment(raw.slice(i + 4, e), i);
      } else if (raw.startsWith("<![CDATA[", i)) {
        // unknown_decl
      } else if (raw.slice(i, i + 9).toLowerCase() === "<!doctype") {
        h.decl(raw.slice(i + 2));
      } else if (raw.startsWith("<!", i)) {
        h.comment(raw.slice(i + 2), i);
      }
      k = n;
    }
    i = k;
  }
  if (i < n) data(escapable ? unescape(raw.slice(i)) : raw.slice(i));
}

// ---------------------------------------------------------------- document

export class Node {
  constructor(tag, attrs, start, tagEnd, line, parent) {
    this.tag = tag;
    this.attrs = attrs; // [[name, value|null], ...]
    this.start = start;
    this.tag_end = tagEnd;
    this.line = line;
    this.parent = parent;
    this.children = [];
    this.index = 0;
  }

  get(name, dflt = null) {
    for (const [k, v] of this.attrs) if (k === name) return v !== null ? v : "";
    return dflt;
  }

  has(name) {
    return this.attrs.some(([k]) => k === name);
  }

  classes() {
    return new Set(splitWs(this.get("class") || ""));
  }

  *ancestors() {
    let n = this.parent;
    while (n !== null && n.tag !== "#root") {
      yield n;
      n = n.parent;
    }
  }

  inside(tag) {
    for (const a of this.ancestors()) if (a.tag === tag) return true;
    return false;
  }
}

export class Document {
  constructor(html) {
    this.html = html;
    this._lineStarts = [0];
    for (let i = html.indexOf("\n"); i !== -1; i = html.indexOf("\n", i + 1)) this._lineStarts.push(i + 1);
    this.root = new Node("#root", [], 0, 0, 1, null);
    this.stack = [this.root];
    this.nodes = [];
    this.comments = []; // [text, line, offset]
    this.decls = [];
    this.styles = []; // {node, text, offset, line}
    this._style = null;
    tokenize(html, {
      starttag: (tag, attrs, start, text, selfclosing) => this._start(tag, attrs, start, text, selfclosing),
      endtag: (tag) => this._end(tag),
      data: (d) => {
        if (this._style !== null) this._style.parts.push(d);
      },
      comment: (text, offset) => this.comments.push([text, this.line_of(offset), offset]),
      decl: (d) => this.decls.push(d),
    });
    if (this._style) this._flushStyle();
  }

  line_of(offset) {
    const ls = this._lineStarts;
    let lo = 0;
    let hi = ls.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ls[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  _start(tag, attrs, start, text, selfclosing) {
    const parent = this.stack[this.stack.length - 1];
    const node = new Node(tag, attrs, start, start + text.length, this.line_of(start), parent);
    node.index = parent.children.length;
    parent.children.push(node);
    this.nodes.push(node);
    if (!VOID.has(tag) && !selfclosing) this.stack.push(node);
    if (tag === "style" && !selfclosing) {
      this._style = { node, parts: [], offset: node.tag_end, line: this.line_of(node.tag_end) };
    }
  }

  _end(tag) {
    if (tag === "style" && this._style) this._flushStyle();
    for (let i = this.stack.length - 1; i > 0; i--) {
      if (this.stack[i].tag === tag) {
        this.stack.length = i;
        break;
      }
    }
  }

  _flushStyle() {
    const s = this._style;
    this._style = null;
    this.styles.push({ node: s.node, text: s.parts.join(""), offset: s.offset, line: s.line });
  }

  find(tag) {
    return this.nodes.filter((n) => n.tag === tag);
  }

  mso_blocks() {
    return this.comments.filter((c) => MSO_COMMENT.test(c[0]));
  }

  mso_text() {
    return this.mso_blocks().map((c) => c[0]).join("\n");
  }

  regular_comments() {
    return this.comments.filter((c) => !/^\s*(\[if|\[endif|<!\[endif|<!)/i.test(c[0]));
  }
}

// ---------------------------------------------------------------- CSS

export class Decl {
  constructor(prop, value, important, line, start, end, raw) {
    Object.assign(this, { prop, value, important, line, start, end, raw });
  }
}

/** selector=null for at-rule statements/blocks. parents = enclosing at-rule preludes. */
export class Rule {
  constructor(kind, line, start, parents) {
    this.kind = kind;
    this.line = line;
    this.start = start;
    this.end = start;
    this.parents = parents;
    this.selector = null;
    this.decls = [];
    this.name = null;
    this.prelude = null;
    this.children = [];
  }
}

const countNl = (s) => {
  let c = 0;
  for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) c++;
  return c;
};

/** Replace comments with spaces (keeping newlines) so offsets stay valid. */
export function blankComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** Split on sep outside of quotes and parentheses; returns [[piece, startOffset], ...]. */
export function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote && s[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(depth - 1, 0);
    else if (ch === sep && depth === 0) {
      out.push([s.slice(start, i), start]);
      start = i + 1;
    }
  }
  out.push([s.slice(start), start]);
  return out;
}

export function parseDecls(text, baseOffset = 0, baseLine = 1) {
  const decls = [];
  for (const [piece, off] of splitTop(text, ";")) {
    const colon = piece.indexOf(":");
    if (colon === -1 || !piece.trim()) continue;
    const prop = piece.slice(0, colon);
    let value = piece.slice(colon + 1);
    if (!/^\s*-{0,2}[A-Za-z_][\w-]*\s*$/.test(prop)) continue;
    value = value.trim();
    let important = false;
    const m = /\s*!\s*important\s*$/i.exec(value);
    if (m) {
      important = true;
      value = value.slice(0, m.index).trimEnd();
    }
    const lead = piece.length - piece.trimStart().length;
    const start = baseOffset + off + lead;
    const line = baseLine + countNl(text.slice(0, off + lead));
    decls.push(new Decl(prop.trim().toLowerCase(), value, important, line, start, baseOffset + off + piece.length, piece.trim()));
  }
  return decls;
}

/** css[i] === '{' -> index of matching '}' (or length). */
function matchBrace(css, i) {
  let depth = 0;
  let quote = null;
  for (let j = i; j < css.length; j++) {
    const ch = css[j];
    if (quote) {
      if (ch === quote && css[j - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return j;
    }
  }
  return css.length;
}

const BLOCK_AT = new Set(["media", "supports", "document", "container", "layer", "-moz-document"]);
const DECL_AT = new Set(["font-face", "page", "viewport", "-ms-viewport", "counter-style", "property"]);

/** Flat list of Rule objects (style rules + at-rules), nested rules flattened with their `parents` chain. */
export function parseCss(css, baseOffset = 0, baseLine = 1, parents = []) {
  const clean = blankComments(css);
  const rules = [];
  const n = clean.length;
  let i = 0;
  while (i < n) {
    while (i < n && " \t\r\n;".includes(clean[i])) i++;
    if (i >= n) break;
    const line = baseLine + countNl(clean.slice(0, i));
    if (clean[i] === "}") {
      i++;
      continue;
    }
    if (clean[i] === "@") {
      const m = /^@([\w-]+)/.exec(clean.slice(i));
      const name = m ? m[1].toLowerCase() : "";
      const j = i + (m ? m[0].length : 1);
      let k = j;
      while (k < n && clean[k] !== "{" && clean[k] !== ";") k++;
      const r = new Rule("at", line, baseOffset + i, [...parents]);
      r.name = name;
      r.prelude = clean.slice(j, k).trim();
      if (k >= n || clean[k] === ";") {
        r.end = baseOffset + Math.min(k + 1, n);
        rules.push(r);
        i = k + 1;
        continue;
      }
      const close = matchBrace(clean, k);
      r.end = baseOffset + close + 1;
      const inner = clean.slice(k + 1, close);
      const innerLine = baseLine + countNl(clean.slice(0, k + 1));
      if (BLOCK_AT.has(name)) {
        r.children = parseCss(inner, baseOffset + k + 1, innerLine, [...parents, `@${name} ${r.prelude}`]);
        rules.push(r, ...r.children);
      } else if (DECL_AT.has(name)) {
        r.decls = parseDecls(inner, baseOffset + k + 1, innerLine);
        rules.push(r);
      } else {
        // keyframes etc.: keep raw, parse inner decls for feature detection
        r.decls = [];
        for (const sub of inner.matchAll(/\{([^{}]*)\}/g)) {
          const s1 = sub.index + 1;
          r.decls.push(...parseDecls(sub[1], baseOffset + k + 1 + s1, innerLine + countNl(inner.slice(0, s1))));
        }
        rules.push(r);
      }
      i = close + 1;
      continue;
    }
    let k = i;
    while (k < n && clean[k] !== "{" && clean[k] !== "}") k++;
    if (k >= n || clean[k] === "}") {
      i = k + 1;
      continue;
    }
    const close = matchBrace(clean, k);
    const r = new Rule("style", line, baseOffset + i, [...parents]);
    r.selector = clean.slice(i, k).trim().replace(/\s+/g, " ");
    const body = clean.slice(k + 1, close);
    const nested = body.includes("{");
    const flatBody = nested ? body.replace(/[^;{}]*\{[^{}]*\}/g, (mm) => " ".repeat(mm.length)) : body;
    r.decls = parseDecls(flatBody, baseOffset + k + 1, baseLine + countNl(clean.slice(0, k + 1)));
    r.name = nested ? "nested" : null;
    r.end = baseOffset + close + 1;
    rules.push(r);
    i = close + 1;
  }
  return rules;
}

// ---------------------------------------------------------------- selectors

const COMPOUND = /^(\*|[a-zA-Z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[^\]]+\])*)$/;

/**
 * Parse a simple selector (type/class/id/attr, descendant ' ' and child '>') into
 * [[combinator, compound]], or null if it uses anything else (pseudo, +, ~).
 */
export function parseSelector(sel) {
  sel = sel.trim();
  if (!sel || /[:+~]|\\/.test(sel)) return null;
  const tokens = sel.match(/\s*>\s*|\s+|[^\s>]+/g) || [];
  const parts = [];
  let comb = " ";
  for (const t of tokens) {
    if (t.trim() === ">") {
      comb = ">";
      continue;
    }
    if (!t.trim()) {
      if (comb !== ">") comb = " ";
      continue;
    }
    const m = COMPOUND.exec(t);
    if (!m || !t) return null;
    const comp = { tag: (m[1] || "*").toLowerCase(), ids: [], classes: [], attrs: [] };
    for (const part of (m[2] || "").match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || []) {
      if (part[0] === "#") comp.ids.push(part.slice(1));
      else if (part[0] === ".") comp.classes.push(part.slice(1));
      else {
        const am = /^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*["']?([^"'\]]*)["']?\s*)?\]$/.exec(part);
        if (!am) return null;
        comp.attrs.push([am[1].toLowerCase(), am[2] ?? null, am[3] ?? null]);
      }
    }
    parts.push([comb, comp]);
    comb = " ";
  }
  return parts.length ? parts : null;
}

export function specificity(parsed) {
  let a = 0;
  let b = 0;
  let c = 0;
  for (const [, comp] of parsed) {
    a += comp.ids.length;
    b += comp.classes.length + comp.attrs.length;
    if (comp.tag !== "*") c++;
  }
  return [a, b, c];
}

function matchCompound(node, comp) {
  if (comp.tag !== "*" && node.tag !== comp.tag) return false;
  if (comp.ids.length && !comp.ids.includes(node.get("id"))) return false;
  if (comp.classes.length) {
    const cls = node.classes();
    if (!comp.classes.every((c) => cls.has(c))) return false;
  }
  for (const [name, op, val] of comp.attrs) {
    const v = node.get(name);
    if (v === null) return false;
    if (op === "=" && v !== val) return false;
    if (op === "~=" && !splitWs(v).includes(val)) return false;
    if (op === "^=" && !v.startsWith(val)) return false;
    if (op === "$=" && !v.endsWith(val)) return false;
    if (op === "*=" && !v.includes(val)) return false;
    if (op === "|=" && !(v === val || v.startsWith(val + "-"))) return false;
  }
  return true;
}

/** Right-to-left match of a parsed selector against a node. */
export function matches(node, parsed) {
  const rec = (n, idx) => {
    const [, comp] = parsed[idx];
    if (!matchCompound(n, comp)) return false;
    if (idx === 0) return true;
    if (parsed[idx][0] === ">") {
      const p = n.parent;
      return p !== null && p.tag !== "#root" && rec(p, idx - 1);
    }
    for (const anc of n.ancestors()) if (rec(anc, idx - 1)) return true;
    return false;
  };
  return rec(node, parsed.length - 1);
}

/** Best-effort element type of the selector's subject (e.g. 'td' for '.x td'), else null. */
export function selectorSubjectTag(sel) {
  const s = sel.trim();
  const parts = s ? s.split(/[\s>+~]+/) : [""];
  const last = parts[parts.length - 1];
  const m = /^([a-zA-Z][\w-]*)/.exec(last);
  return m ? m[1].toLowerCase() : null;
}
