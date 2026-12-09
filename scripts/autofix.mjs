#!/usr/bin/env node
// Node port of autofix.py: same steps, options, output and exit codes. No dependencies (Node >= 18).
import { writeFileSync } from "node:fs";
import * as core from "./_core.mjs";
import * as colors from "./_colors.mjs";
import { analyze } from "./_analyze.mjs";
import { isMain, parseArgs, runMain } from "./_cli.mjs";
import { Document, matches, parseCss, parseDecls, parseSelector, specificity, splitTop } from "./_doc.mjs";
import { cmpTuple, count, dumps, pyFixed, rstrip, sortedBy } from "./_py.mjs";

const DOC = `Automatically rewrite email HTML into its most compatible form, then re-lint.

Usage:
  autofix.mjs email.html                    # writes email.fixed.html, prints what changed + remaining issues
  autofix.mjs email.html -o out.html
  autofix.mjs email.html --in-place
  autofix.mjs email.mjml -o email.html      # compiles MJML first (fix the MJML source too!)
  autofix.mjs email.html --only colors,units --json
  autofix.mjs email.html --tables           # also reset layout tables (role/cellpadding/cellspacing/border)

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
`;

export const ALL_STEPS = ["comments", "colors", "units", "vars", "calc", "important", "inline", "head", "images", "outlook"];
const OPT_IN = ["tables"];
const COLOR_PROPS_WITH_FALLBACK = /^(color|background|background-color|border(-(top|right|bottom|left))?(-color)?|outline(-color)?)$/;
const STYLE_ATTR_SRC = String.raw`(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')`;

/** STYLE_ATTR.search(text) -> {start2, end2, g3, g4} (group 2 = quoted value) or null. */
function styleAttr(text) {
  const m = new RegExp(STYLE_ATTR_SRC, "i").exec(text);
  if (!m) return null;
  const start2 = m.index + m[1].length;
  return { start2, end2: start2 + m[2].length, g3: m[3] ?? null, g4: m[4] ?? null };
}

export class Fixer {
  constructor(html, steps) {
    this.html = html;
    this.steps = new Set(steps);
    this.changes = {};
    this.notes = [];
    this.var_map = new Map();
  }

  log(step, n = 1) {
    if (n) this.changes[step] = (this.changes[step] || 0) + n;
  }

  // ------------------------------------------------------------------ CSS value transforms
  collectVars() {
    const doc = new Document(this.html);
    const varMap = new Map();
    const texts = [...doc.styles.map((s) => s.text), ...doc.nodes.map((n) => n.get("style") || "")];
    for (const t of texts) {
      for (const m of t.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) varMap.set(m[1], m[2].trim().replace(/\s*!\s*important\s*$/i, ""));
    }
    this.var_map = varMap;
  }

  fixValue(prop, value) {
    let v = value;
    if (this.steps.has("vars") && v.includes("var(")) {
      for (let k = 0; k < 6; k++) {
        const nv = v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g,
          (m0, name, dflt) => (this.var_map.has(name) ? this.var_map.get(name) : (dflt || "").trim() || m0));
        if (nv === v) break;
        v = nv;
      }
      if (v !== value) this.log("vars");
      if (v.includes("var(")) this.notes.push(`unresolved CSS variable in '${prop}: ${value}'`);
    }
    if (this.steps.has("units") && /\d(rem)\b/.test(v)) {
      const v2 = v.replace(/(-?\d*\.?\d+)rem\b/g, (_, x) => fmtPx(parseFloat(x) * 16));
      if (v2 !== v) {
        this.log("units", (v.match(/\drem\b/g) || []).length);
        v = v2;
      }
    }
    if (this.steps.has("calc") && v.includes("calc(")) {
      const v2 = v.replace(/calc\(((?:[^()]|\([^()]*\))*)\)/g, evalCalc);
      if (v2 !== v) {
        this.log("calc");
        v = v2;
      }
    }
    return v;
  }

  /** -> [valueForOldClients | null, modernValue] */
  fixColors(prop, value) {
    if (!this.steps.has("colors") || !colors.hasFunc(value)) return [null, value];
    let translucent = false;
    const opaque = (m0, name, args) => {
      const p = colors.parse(name, args);
      if (!p) return m0;
      const [r, g, b, a] = p;
      if (a >= 0.999) return colors.toHex(r, g, b);
      translucent = true;
      return colors.toHex(...colors.blendWhite(r, g, b, a));
    };
    const legacy = (m0, name, args) => {
      const p = colors.parse(name, args);
      if (!p) return m0;
      const [r, g, b, a] = p;
      return a >= 0.999 ? colors.toHex(r, g, b) : colors.legacyRgba(r, g, b, a);
    };
    const solid = value.replace(colors.FUNC(), opaque);
    const modern = value.replace(colors.FUNC(), legacy);
    this.log("colors");
    if (!translucent) return [null, solid];
    if (COLOR_PROPS_WITH_FALLBACK.test(prop)) return [solid, modern]; // hex fallback first, then rgba
    return [null, modern];
  }

  /** Rewrite a declaration list (no braces). */
  fixDeclBlock(text, inline = false) {
    const out = [];
    let changed = false;
    for (const [piece] of splitTop(text, ";")) {
      if (!piece.trim()) continue;
      const colon = piece.indexOf(":");
      if (colon === -1) {
        out.push(piece.trim());
        continue;
      }
      const propS = piece.slice(0, colon).trim();
      const propL = propS.toLowerCase();
      let val = piece.slice(colon + 1).trim();
      let imp = "";
      const m = /\s*!\s*important\s*$/i.exec(val);
      if (m) {
        imp = " !important";
        if (this.steps.has("important") && m[0] !== " !important") {
          this.log("important");
          changed = true;
        } else if (!this.steps.has("important")) {
          imp = m[0];
        }
        val = val.slice(0, m.index).trimEnd();
      }
      if (propL.startsWith("--") && this.steps.has("vars")) {
        changed = true;
        continue;
      }
      let newVal = this.fixValue(propL, val);
      let fallback;
      [fallback, newVal] = this.fixColors(propL, newVal);
      if (fallback) out.push(`${propS}:${fallback}${imp}`);
      if (newVal !== val || fallback) changed = true;
      out.push(changed || newVal !== val ? `${propS}:${newVal}${imp}` : piece.trim());
    }
    if (!changed && !(this.steps.has("comments") && text.includes("/*"))) return text;
    return out.join("; ") + (!inline ? ";" : "");
  }

  fixStylesheet(css) {
    if (this.steps.has("comments") && css.includes("/*")) {
      this.log("comments", count(css, "/*"));
      css = css.replace(/\/\*[\s\S]*?\*\//g, "");
    }
    css = css.replace(/\{([^{}]*)\}/g, (_, body) => "{" + this.fixDeclBlock(body) + "}");
    // drop rules emptied by variable removal, e.g. ":root {;}"
    return css.replace(/(^|[}\n])[ \t]*[^{}@;\n]+\{\s*;?\s*\}[ \t]*\n?/g, "$1");
  }

  fixInlineStyle(style) {
    if (this.steps.has("comments") && style.includes("/*")) {
      this.log("comments", count(style, "/*"));
      style = style.replace(/\/\*[\s\S]*?\*\//g, "");
    }
    return this.fixDeclBlock(style, true);
  }

  // ------------------------------------------------------------------ phase 1: CSS rewrite
  phaseCss() {
    this.collectVars();
    const doc = new Document(this.html);
    const edits = [];
    for (const s of doc.styles) {
      const nw = this.fixStylesheet(s.text);
      if (nw !== s.text) edits.push([s.offset, s.offset + s.text.length, nw]);
    }
    for (const n of doc.nodes) {
      const tagText = this.html.slice(n.start, n.tag_end);
      const m = styleAttr(tagText);
      if (!m) continue;
      const raw = m.g3 !== null ? m.g3 : m.g4;
      let nw = this.fixInlineStyle(raw);
      if (nw !== raw) {
        const q = m.g3 !== null ? '"' : "'";
        nw = nw.split(q).join(q === '"' ? "'" : '"');
        edits.push([n.start + m.start2, n.start + m.end2, `${q}${nw}${q}`]);
      }
    }
    this.html = applyEdits(this.html, edits);
  }

  // ------------------------------------------------------------------ phase 2: inline
  phaseInline() {
    const doc = new Document(this.html);
    const perNode = new Map();
    const removals = [];
    let order = 0;
    const bodyNodes = doc.nodes.filter((n) => !["html", "head", "meta", "title", "style", "link", "base"].includes(n.tag) && !n.inside("head"));
    for (const s of doc.styles) {
      for (const r of parseCss(s.text, s.offset, s.line)) {
        if (r.kind !== "style" || r.parents.length || !r.decls.length || r.name === "nested") continue;
        const parts = r.selector.split(",").map((p) => p.trim());
        let keep = false;
        for (const part of parts) {
          order++;
          if (/(^|[\s>+~,])(body|html|:root)\b/.test(part)) {
            keep = true;
            continue;
          }
          let parsed = parseSelector(part);
          if (parsed && parsed.length === 1 && parsed[0][1].tag === "*" &&
              !(parsed[0][1].ids.length || parsed[0][1].classes.length || parsed[0][1].attrs.length)) {
            parsed = null; // don't stamp `* {}` onto every element
          }
          if (!parsed) {
            keep = true;
            continue;
          }
          let hit = false;
          for (const node of bodyNodes) {
            if (matches(node, parsed)) {
              hit = true;
              if (!perNode.has(node)) perNode.set(node, []);
              perNode.get(node).push([specificity(parsed), order, r.decls]);
            }
          }
          if (!hit) keep = true;
        }
        if (!keep) removals.push([r.start, r.end, ""]);
      }
    }
    if (!perNode.size) return;
    const edits = [];
    let nInlined = 0;
    for (const [node, list] of perNode) {
      const ents = sortedBy(list, (e) => [e[0], e[1]]);
      let groups = []; // [bucket, [[prop, value]...]]
      for (const [, , decls] of ents) {
        groups.push([0, decls.filter((d) => !d.important).map((d) => [d.prop, d.value])]);
        groups.push([2, decls.filter((d) => d.important).map((d) => [d.prop, d.value])]);
      }
      const tagText = this.html.slice(node.start, node.tag_end);
      const m = styleAttr(tagText);
      const existing = m && m.g3 !== null ? m.g3 : m ? m.g4 : "";
      groups.push([1, parseDecls(existing || "").map((d) => [d.prop, d.value])]);
      groups = sortedBy(groups, (g) => [g[0]]); // stable: rule order kept inside bucket
      const final = new Map();
      for (const [, decls] of groups) {
        const byprop = new Map();
        for (const [p, v] of decls) {
          if (!byprop.has(p)) byprop.set(p, []);
          byprop.get(p).push(v);
        }
        for (const [p, vals] of byprop) {
          final.delete(p);
          final.set(p, vals);
        }
      }
      const style = [...final].flatMap(([p, vals]) => vals.map((v) => `${p}:${v}`)).join("; ").split('"').join("'");
      const newTag = m ? tagText.slice(0, m.start2) + `"${style}"` + tagText.slice(m.end2) : insertAttr(tagText, "style", style);
      if (newTag !== tagText) {
        edits.push([node.start, node.tag_end, newTag]);
        nInlined++;
      }
    }
    this.log("inline", nInlined);
    this.html = applyEdits(this.html, [...edits, ...removals]);
    // drop <style> elements that are now empty
    this.html = this.html.replace(/<style[^>]*>\s*<\/style>\s*/g, "");
  }

  // ------------------------------------------------------------------ phase 3: structure
  phaseStructure() {
    const doc = new Document(this.html);
    const edits = [];
    const heads = doc.find("head");
    const head = heads.length ? heads[0] : null;
    const htmlNodes = doc.find("html");
    const inserts = [];
    if (this.steps.has("head")) {
      const bodyStyles = doc.styles.filter((s) => s.node.inside("body"));
      if (bodyStyles.length && head) {
        for (const s of bodyStyles) {
          let end = this.html.indexOf("</style>", s.offset);
          end = end !== -1 ? end + "</style>".length : s.offset + s.text.length;
          const block = this.html.slice(s.node.start, end);
          edits.push([s.node.start, end, ""]);
          inserts.push(block);
        }
        this.log("head", bodyStyles.length);
      }
      if (head) {
        const metas = doc.find("meta");
        if (!metas.some((m) => m.get("charset") !== null || (m.get("content") || "").toLowerCase().includes("charset"))) {
          inserts.unshift('<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">');
          this.log("head");
        }
        if (!metas.some((m) => (m.get("name") || "").toLowerCase() === "viewport")) {
          inserts.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
          this.log("head");
        }
        if (!metas.some((m) => (m.get("name") || "").toLowerCase() === "x-apple-disable-message-reformatting")) {
          inserts.push('<meta name="x-apple-disable-message-reformatting">');
          this.log("head");
        }
        if (!this.html.includes("PixelsPerInch")) {
          inserts.push("<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/>" +
            "<o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->");
          this.log("head");
        }
        if (inserts.length) edits.push([head.tag_end, head.tag_end, "\n" + inserts.join("\n")]);
      } else if (doc.nodes.length) {
        this.notes.push("no <head>: skipped meta/Office settings (is this a fragment?)");
      }
      if (htmlNodes.length) {
        const h = htmlNodes[0];
        const tagText = this.html.slice(h.start, h.tag_end);
        let newTag = tagText;
        const usesOffice = this.html.includes("<o:") || inserts.some((i) => i.includes("o:"));
        if ((this.html.includes("<v:") || usesOffice) && !h.has("xmlns:v")) newTag = insertAttr(newTag, "xmlns:v", "urn:schemas-microsoft-com:vml");
        if (usesOffice && !h.has("xmlns:o")) newTag = insertAttr(newTag, "xmlns:o", "urn:schemas-microsoft-com:office:office");
        if (newTag !== tagText) {
          edits.push([h.start, h.tag_end, newTag]);
          this.log("head");
        }
      }
    }
    for (const n of doc.nodes) {
      const tagText = this.html.slice(n.start, n.tag_end);
      let newTag = tagText;
      const style = n.get("style") || "";
      if (this.steps.has("images") && n.tag === "img" && !n.has("width")) {
        let w = null;
        let m = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/.exec(style);
        if (m) w = m[1];
        else {
          m = /max-width\s*:\s*(\d+(?:\.\d+)?)px/.exec(style);
          if (m) w = m[1];
        }
        if (w) {
          newTag = insertAttr(newTag, "width", String(Math.trunc(parseFloat(w))));
          this.log("images");
        } else {
          this.notes.push(`line ${n.line}: <img> without width attribute and no px width to copy; add width="N" (pixel width shown)`);
        }
      }
      if (this.steps.has("outlook") && style) {
        let newStyle = style;
        if (/display\s*:\s*none/.test(style) && !style.includes("mso-hide")) newStyle = rstrip(newStyle, "; ") + "; mso-hide:all";
        if (/line-height\s*:\s*[\d.]+(px|pt)/.test(style) && !style.includes("mso-line-height-rule")) {
          newStyle = "mso-line-height-rule:exactly; " + newStyle;
        }
        if (newStyle !== style) {
          const m = styleAttr(newTag);
          if (m) {
            const q = m.g3 !== null ? '"' : "'";
            newTag = newTag.slice(0, m.start2) + q + newStyle.split(q).join(q === '"' ? "'" : '"') + q + newTag.slice(m.end2);
            this.log("outlook");
          }
        }
      }
      if (this.steps.has("tables") && n.tag === "table") {
        for (const [attr, val] of [["role", "presentation"], ["cellpadding", "0"], ["cellspacing", "0"], ["border", "0"]]) {
          if (!n.has(attr)) {
            newTag = insertAttr(newTag, attr, val);
            this.log("tables");
          }
        }
      }
      if (newTag !== tagText) edits.push([n.start, n.tag_end, newTag]);
    }
    this.html = applyEdits(this.html, edits);
  }

  run() {
    const has = (...s) => s.some((x) => this.steps.has(x));
    if (has("comments", "colors", "units", "vars", "calc", "important")) this.phaseCss();
    if (has("inline")) this.phaseInline();
    if (has("head", "images", "outlook", "tables")) this.phaseStructure();
    return this.html;
  }
}

// ---------------------------------------------------------------------- helpers

const fmtPx = (x) => (rstrip(rstrip(pyFixed(x, 2), "0"), ".") || "0") + "px";

/**
 * Evaluate the arithmetic Python's eval() would accept here: numbers, + - * / // ** and parens.
 * Returns null on anything Python would reject (SyntaxError, ZeroDivisionError, …).
 */
export function pyArith(src) {
  const toks = [];
  const re = /\s*(\*\*|\/\/|\d+\.\d*|\.\d+|\d+|[-+*/()]|\S)/y;
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < src.length && (m = re.exec(src))) toks.push(m[1]);
  if (src.slice(re.lastIndex).trim()) return null;
  let i = 0;
  const peek = () => toks[i];
  const isNum = (t) => t !== undefined && /^(\d+\.\d*|\.\d+|\d+)$/.test(t);
  const fail = () => {
    throw new SyntaxError("bad expression");
  };
  const num = (t) => {
    if (/^\d+$/.test(t) && /^0\d/.test(t) && /[1-9]/.test(t)) fail(); // 05: leading zeros in int literal
    return { v: Number(t), float: t.includes(".") };
  };
  const atom = () => {
    const t = toks[i++];
    if (isNum(t)) {
      if (isNum(peek())) fail(); // "1 2" / "1.5.2"
      return num(t);
    }
    if (t === "(") {
      const v = expr();
      if (toks[i++] !== ")") fail();
      if (peek() === "(" || isNum(peek())) fail(); // calling / juxtaposition
      return v;
    }
    return fail();
  };
  const power = () => {
    const base = atom();
    if (peek() === "**") {
      i++;
      const exp = unary();
      if (base.v === 0 && exp.v < 0) throw new RangeError("ZeroDivisionError");
      const v = base.v ** exp.v;
      if (base.v < 0 && !Number.isInteger(exp.v)) fail(); // complex result in Python
      return { v, float: base.float || exp.float || exp.v < 0 };
    }
    return base;
  };
  const unary = () => {
    if (peek() === "-" || peek() === "+") {
      const op = toks[i++];
      const x = unary();
      return { v: op === "-" ? -x.v : x.v, float: x.float };
    }
    return power();
  };
  const term = () => {
    let x = unary();
    while (["*", "/", "//"].includes(peek())) {
      const op = toks[i++];
      const y = unary();
      if ((op === "/" || op === "//") && y.v === 0) throw new RangeError("ZeroDivisionError");
      if (op === "*") x = { v: x.v * y.v, float: x.float || y.float };
      else if (op === "/") x = { v: x.v / y.v, float: true };
      else x = { v: Math.floor(x.v / y.v), float: x.float || y.float };
    }
    return x;
  };
  const expr = () => {
    let x = term();
    while (peek() === "+" || peek() === "-") {
      const op = toks[i++];
      const y = term();
      x = { v: op === "+" ? x.v + y.v : x.v - y.v, float: x.float || y.float };
    }
    return x;
  };
  try {
    if (!toks.length) return null;
    const r = expr();
    if (i !== toks.length) return null;
    return r.v;
  } catch {
    return null;
  }
}

function evalCalc(m0, expr) {
  const units = new Set([...expr.matchAll(/\d(px|%|em|rem|pt|vw|vh)\b/g)].map((x) => x[1]));
  if (units.size > 1) return m0;
  const unit = units.size ? [...units][0] : "";
  const bare = expr.replace(/(\d)(px|%|em|rem|pt|vw|vh)\b/g, "$1");
  if (!/^[\d.\s+\-*/()]+$/.test(bare)) return m0;
  const val = pyArith(bare);
  if (val === null || !Number.isFinite(val)) return m0;
  return (rstrip(rstrip(pyFixed(val, 4), "0"), ".") || "0") + unit;
}

export function insertAttr(tagText, name, value) {
  value = value.split('"').join("&quot;");
  if (tagText.endsWith("/>")) return tagText.slice(0, -2).trimEnd() + ` ${name}="${value}" />`;
  return tagText.slice(0, -1).trimEnd() + ` ${name}="${value}">`;
}

export function applyEdits(text, edits) {
  const ordered = [...edits].sort((a, b) => cmpTuple([b[0], b[1]], [a[0], a[1]]));
  for (const [start, end, rep] of ordered) text = text.slice(0, start) + rep + text.slice(end);
  return text;
}

const out = (s = "") => process.stdout.write(s + "\n");

export async function main(argv) {
  const a = parseArgs(argv, {
    prog: "autofix.mjs", doc: DOC,
    positionals: [{ name: "file" }],
    options: [
      { name: "--output", alias: "-o" },
      { name: "--in-place", flag: true },
      { name: "--only", default: "" },
      { name: "--skip", default: "" },
      { name: "--tables", flag: true },
      { name: "--clients", default: "all" },
      { name: "--json", flag: true },
      { name: "--dry-run", flag: true },
    ],
  });
  let steps = a.only.split(",").map((s) => s.trim()).filter(Boolean);
  if (!steps.length) steps = [...ALL_STEPS];
  const skip = new Set(a.skip.split(",").map((x) => x.trim()));
  steps = steps.filter((s) => !skip.has(s));
  if (a.tables && !steps.includes("tables")) steps.push("tables");
  const bad = steps.filter((s) => ![...ALL_STEPS, ...OPT_IN].includes(s));
  if (bad.length) {
    process.stderr.write(`unknown step(s): ${bad.join(", ")}\n`);
    return 2;
  }

  const [html, meta] = core.loadInput(a.file);
  const targets = core.resolveClients(a.clients);
  const before = analyze(html, targets).summary;
  const fx = new Fixer(html, steps);
  const fixed = fx.run();
  const afterRep = analyze(fixed, targets);
  const after = afterRep.summary;

  let outPath = null;
  if (!a.dry_run) {
    if (a.in_place && meta.source === "html" && a.file !== "-") outPath = a.file;
    else if (a.output) outPath = a.output;
    else if (a.file !== "-") outPath = a.file.replace(/\.(html?|mjml)$/, "") + ".fixed.html";
    if (outPath) {
      writeFileSync(outPath, fixed, "utf8");
    } else {
      process.stdout.write(fixed);
      return 0;
    }
  }

  const remaining = afterRep.issues.filter((i) => i.severity === "error" || i.severity === "warning");
  const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
  if (a.json) {
    out(dumps({ output: outPath, steps, changes: fx.changes, notes: fx.notes,
      before: pick(before, ["errors", "warnings", "infos", "size_bytes"]),
      after: pick(after, ["errors", "warnings", "infos", "size_bytes"]),
      remaining: remaining.map((i) => pick(i, ["severity", "id", "title", "message", "fix", "occurrences"])) }, { indent: 1 }));
  } else {
    out(`autofix -> ${outPath || "(dry run)"}`);
    out("changes: " + (Object.entries(fx.changes).map(([k, v]) => `${k}=${v}`).join(", ") || "none"));
    out(`before: ${before.errors} errors, ${before.warnings} warnings (${pyFixed(before.size_bytes / 1024, 1)} KB)`);
    out(`after:  ${after.errors} errors, ${after.warnings} warnings (${pyFixed(after.size_bytes / 1024, 1)} KB)`);
    for (const n of fx.notes.slice(0, 15)) out(`note: ${n}`);
    if (meta.source === "mjml") out("note: input was MJML; the fixed file is compiled HTML. Apply the same changes in the .mjml source.");
    if (remaining.length) {
      out("\nNeeds manual fixes (see references/fixes.md):");
      for (const i of remaining) {
        const lines = [...new Set(i.occurrences.map((o) => o.line).filter(Boolean))].sort((x, y) => x - y);
        out(`- ${i.severity.toUpperCase()} [${i.id}] ${i.title}` + (lines.length ? ` (line ${lines.slice(0, 5).join(", ")})` : ""));
        if (i.fix) out(`    fix: ${i.fix}`);
      }
    }
  }
  return after.errors ? 1 : 0;
}

if (isMain(import.meta.url)) runMain(main);
