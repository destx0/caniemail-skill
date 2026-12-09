// Detect caniemail features + client quirks in email HTML and grade them. Node port of _analyze.py.
//
// Severity model (goal: the email works everywhere, including classic Outlook):
//   error    breaks in a MAJOR client (or makes a client drop other CSS too), no fallback found
//   warning  breaks only in minor clients, or a decorative/enhancement feature fails somewhere,
//            or a known quirk is likely to bite
//   info     partial support worth knowing; nothing visibly breaks in the common case
import * as core from "./_core.mjs";
import { Document, blankComments, parseCss, parseDecls, selectorSubjectTag } from "./_doc.mjs";
import { cmp, cpSlice, hasOwn, keys, ordered, pk, sorted, splitWs, unpk, utf8Len } from "./_py.mjs";
import { runRules } from "./_rules.mjs";

// --------------------------------------------------------------------------- classification

export const ENHANCEMENT = new Set([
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
]);
// Unsupported = silently ignored, nothing visible breaks.
export const NEUTRAL = new Set(["html-doctype", "html-target", "html-lang", "html-role", "html-aria-describedby",
  "html-aria-hidden", "html-aria-label", "html-aria-labelledby", "html-aria-live", "html-loading-attribute", "bimi"]);
export const STRUCTURAL = new Set([
  "html-body", "html-doctype", "html-style", "html-comments", "css-comments", "html-div", "html-span", "html-p", "html-table",
  "html-img", "css-selector-class", "css-selector-type", "css-selector-descendant", "css-selector-grouping",
  "css-selector-id", "css-selector-chaining", "css-selector-universal", "css-important", "html-h1-h6",
  "css-unit-px", "css-unit-percent", "html-mailto-links", "html-width", "html-height", "html-align",
  "html-valign", "html-cellpadding", "html-cellspacing", "html-strong", "css-display",
]);

const BG_SLUGS = new Set(["css-background-image", "css-linear-gradient", "css-radial-gradient", "css-conic-gradient", "css-background"]);
// Values inside these properties only matter decoratively (rgba() in a box-shadow, etc.)
const DECORATIVE_PROPS = /^(-\w+-)?(box-shadow|text-shadow|border-radius|outline.*|transition.*|animation.*|filter|backdrop-filter|cursor|text-decoration-color|caret-color|accent-color)$/;

const VML_BG = String.raw`<v:(rect|fill|image|background|roundrect)\b`;
const VML_BG2 = String.raw`<v:(rect|fill|image|background)\b`;
const GHOST = String.raw`<table\b`;
// Fallbacks that, if present in MSO conditional comments, cover classic Outlook.
const FALLBACKS = {
  "css-background-image": [VML_BG, "VML background"],
  "css-background": [VML_BG, "VML background"],
  "css-background-position": [VML_BG2, "VML background"],
  "css-background-repeat": [VML_BG2, "VML background"],
  "css-background-size": [VML_BG2, "VML background"],
  "css-background-origin": [VML_BG2, "VML background"],
  "css-background-clip": [VML_BG2, "VML background"],
  "css-linear-gradient": [String.raw`<v:fill[^>]*type="?gradient`, "VML gradient"],
  "css-radial-gradient": [String.raw`<v:fill[^>]*type="?gradient`, "VML gradient"],
  "css-border-radius": [String.raw`<v:roundrect\b`, "VML roundrect"],
  "css-display-flex": [GHOST, "MSO ghost table"],
  "css-display-grid": [GHOST, "MSO ghost table"],
  "css-flex-wrap": [GHOST, "MSO ghost table"],
  "css-flex-direction": [GHOST, "MSO ghost table"],
  "css-gap": [GHOST, "MSO ghost table"],
  "css-max-width": [GHOST, "MSO ghost table"],
  "css-float": [GHOST, "MSO ghost table"],
  "css-display": [GHOST, "MSO ghost table"],
  "css-min-width": [GHOST, "MSO ghost table"],
  "css-width": [GHOST, "MSO ghost table"],
  "css-height": [GHOST, "MSO ghost table"],
  "css-padding": [GHOST, "MSO ghost table"],
  "css-margin": [GHOST, "MSO ghost table"],
  "css-at-media": ["", "Outlook shows the desktop layout"],
};
const GLOBAL_FALLBACKS = { "css-display-none": [String.raw`mso-hide\s*:\s*all`, "mso-hide:all"] };

// Destructive notes that only apply under a condition (occurrence -> bool).
const WS_COLOR = /\b(rgba?|hsla?)\(\s*-?[\d.]+%?\s+-?[\d.]/i;
function commentCollateral(occs, note) {
  const inline = occs.some((o) => o.where === "style=");
  const block = occs.some((o) => o.where === "<style>");
  const n = note.toLowerCase();
  const hitInline = /(inside|inline) `?style`? attribute (strips|is removed)|entire inline `?style`? attribute/.test(n);
  const hitBlock = /entire rule is removed/.test(n);
  return (inline && hitInline) || (block && hitBlock);
}

// (occurrences, note text) -> does this destructive note actually apply here?
const DESTRUCTIVE_CONDITIONS = {
  "css-rgb": (occs) => occs.some((o) => WS_COLOR.test(o.value || "")),
  "css-rgba": (occs) => occs.some((o) => WS_COLOR.test(o.value || "")),
  "css-comments": commentCollateral,
};

// --------------------------------------------------------------------------- detection maps

const TAG_MAP = { ul: "html-lists", ol: "html-lists", dl: "html-lists", h1: "html-h1-h6", h2: "html-h1-h6",
  h3: "html-h1-h6", h4: "html-h1-h6", h5: "html-h1-h6", h6: "html-h1-h6",
  map: "html-image-maps", area: "html-image-maps", svg: "html-svg" };
const ATTR_MAP = { "align": "html-align", "valign": "html-valign", "background": "html-background",
  "cellpadding": "html-cellpadding", "cellspacing": "html-cellspacing", "dir": "html-dir",
  "lang": "html-lang", "hidden": "html-hidden", "required": "html-required", "role": "html-role",
  "target": "html-target", "loading": "html-loading-attribute", "srcset": "html-srcset",
  "sizes": "html-srcset", "popover": "html-popover", "inert": "css-inert-attribute",
  "command": "html-command-attribute", "commandfor": "html-command-attribute", "usemap": "html-image-maps",
  "aria-describedby": "html-aria-describedby", "aria-hidden": "html-aria-hidden",
  "aria-label": "html-aria-label", "aria-labelledby": "html-aria-labelledby", "aria-live": "html-aria-live" };
const UNIT_MAP = { "px": "css-unit-px", "em": "css-unit-em", "rem": "css-unit-rem", "%": "css-unit-percent",
  "pt": "css-unit-pt", "vh": "css-unit-vh", "vw": "css-unit-vw", "vmin": "css-unit-vmin",
  "vmax": "css-unit-vmax", "ch": "css-unit-ch", "ex": "css-unit-ex", "cm": "css-unit-cm",
  "mm": "css-unit-mm", "in": "css-unit-in", "pc": "css-unit-pc" };
const FUNC_MAP = { "calc": "css-unit-calc", "rgb": "css-rgb", "rgba": "css-rgba", "clamp": "css-function-clamp",
  "min": "css-function-min", "max": "css-function-max", "light-dark": "css-function-light-dark",
  "linear-gradient": "css-linear-gradient", "radial-gradient": "css-radial-gradient",
  "conic-gradient": "css-conic-gradient", "repeating-linear-gradient": "css-linear-gradient",
  "repeating-radial-gradient": "css-radial-gradient", "lch": "css-modern-color",
  "oklch": "css-modern-color", "lab": "css-modern-color", "oklab": "css-modern-color", "var": "css-variables" };
const IMG_EXT = { png: "image-png", jpg: "image-jpg", jpeg: "image-jpg", gif: "image-gif", webp: "image-webp",
  avif: "image-avif", svg: "image-svg", bmp: "image-bmp", tif: "image-tiff", tiff: "image-tiff",
  ico: "image-ico", heic: "image-heif", heif: "image-heif", apng: "image-apng", mp4: "image-mp4" };
const MEDIA_FEATURES = { "prefers-color-scheme": "css-at-media-prefers-color-scheme",
  "prefers-reduced-motion": "css-at-media-prefers-reduced-motion",
  "orientation": "css-at-media-orientation", "hover": "css-at-media-hover",
  "any-hover": "css-at-media-hover", "-webkit-device-pixel-ratio": "css-at-media-device-pixel-ratio",
  "-webkit-min-device-pixel-ratio": "css-at-media-device-pixel-ratio",
  "min-resolution": "css-at-media-device-pixel-ratio" };
const PREFIX_MAP = [["margin-inline-start", "css-margin-inline-start-end"], ["margin-inline-end", "css-margin-inline-start-end"],
  ["margin-block-start", "css-margin-block-start-end"], ["margin-block-end", "css-margin-block-start-end"],
  ["margin-inline", "css-margin-inline-block"], ["margin-block", "css-margin-inline-block"],
  ["padding-inline-start", "css-padding-inline-start-end"], ["padding-inline-end", "css-padding-inline-start-end"],
  ["padding-block-start", "css-padding-block-start-end"], ["padding-block-end", "css-padding-block-start-end"],
  ["padding-inline", "css-padding-inline-block"], ["padding-block", "css-padding-inline-block"],
  ["border-inline", "css-border-inline-block"], ["border-block", "css-border-inline-block"],
  ["border-top-left-radius", "css-border-radius"], ["border-top-right-radius", "css-border-radius"],
  ["border-bottom-left-radius", "css-border-radius"], ["border-bottom-right-radius", "css-border-radius"],
  ["border-start", "css-border-radius-logical"], ["border-end", "css-border-radius-logical"],
  ["border-image", "css-border-image"], ["border-spacing", "css-border-spacing"],
  ["border-collapse", "css-border-collapse"], ["border-", "css-border"], ["margin-", "css-margin"],
  ["padding-", "css-padding"], ["grid-template", "css-grid-template"], ["grid-", "css-display-grid"],
  ["scroll-snap", "css-scroll-snap"], ["animation", "css-animation"], ["transition", "css-transition"],
  ["column-", "css-column-layout-properties"], ["list-style", "css-list-style"],
  ["text-decoration", "css-text-decoration"], ["flex-", "css-display-flex"],
  ["background-", "css-background"], ["mask", "css-mask-image"]];
export const SYSTEM_FONTS = new Set(["arial", "helvetica", "helvetica neue", "verdana", "tahoma", "trebuchet ms", "georgia",
  "times", "times new roman", "courier", "courier new", "segoe ui", "calibri", "cambria",
  "lucida grande", "lucida sans unicode", "lucida console", "geneva", "garamond", "palatino",
  "palatino linotype", "book antiqua", "impact", "comic sans ms", "roboto", "-apple-system",
  "blinkmacsystemfont", "system-ui", "sans-serif", "serif", "monospace", "cursive", "fantasy",
  "san francisco", "sf pro text", "sf pro display", "consolas", "menlo", "monaco", "aptos",
  "inherit", "initial", "ui-sans-serif", "ui-serif", "ui-monospace"]);
export const GENERIC_FONTS = new Set(["sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui"]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isHtmlNode = (x) => x && typeof x.has === "function";

export class Detector {
  constructor(html) {
    this.html = html;
    this.doc = new Document(html);
    this.occ = new Map(); // slug -> occurrence objects (insertion ordered)
    this.css_decls = []; // [decl, tag, where, nodeOrRule]
    this.feats = core.features();
    this.idx = core.nameIndex();
    this._in_media = false;
    this._run();
  }

  add(slug, line, where, snippet, tag = null, prop = null, value = null, fallback = false) {
    if (slug && hasOwn(this.feats, slug)) {
      if (!this.occ.has(slug)) this.occ.set(slug, []);
      this.occ.get(slug).push({ line, where, snippet: cpSlice(snippet, 0, 100), tag, prop, value, fallback,
        in_media: this._in_media });
    }
  }

  // -- CSS
  cssValueFeatures(prop, value) {
    const bare = prop.replace(/^-(webkit|moz|ms|o)-/, "");
    const v = value.toLowerCase();
    const out = [];
    if (prop.startsWith("--")) return ["css-variables"];
    if (prop.startsWith("mso-")) return [];
    if (bare === "display") {
      const sp = splitWs(v);
      const first = sp.length ? sp[0] : "";
      out.push({ "flex": "css-display-flex", "inline-flex": "css-display-flex", "grid": "css-display-grid",
        "inline-grid": "css-display-grid", "none": "css-display-none" }[first] || "css-display");
    } else if (bare === "flex-direction") {
      out.push(v.includes("column") ? "css-flex-direction" : "css-display-flex");
    } else if (bare === "flex-wrap") {
      out.push(v.includes("wrap") && !v.includes("nowrap") ? "css-flex-wrap" : "css-display-flex");
    } else if (["width", "height", "max-width", "max-height", "min-width", "min-height"].includes(bare)) {
      out.push("css-" + bare);
    } else if (this.idx.has(bare) && this.idx.get(bare).startsWith("css-")) {
      out.push(this.idx.get(bare));
    } else {
      for (const [pre, slug] of PREFIX_MAP) {
        if (bare.startsWith(pre)) {
          out.push(slug);
          break;
        }
      }
    }
    if (bare.includes("background") && v.includes("url(")) out.push("css-background-image");
    for (const fm of v.matchAll(/([a-z-]+)\(/g)) out.push(FUNC_MAP[fm[1]]);
    for (const um of v.matchAll(/(?<![\w#.-])-?\d*\.?\d+(px|r?em|%|pt|vh|vw|vmin|vmax|ch|ex|cm|mm|in|pc)(?![\w-])/g)) {
      out.push(UNIT_MAP[um[1]]);
    }
    for (const [kw, slug] of [["fit-content", "css-intrinsic-size"], ["min-content", "css-intrinsic-size"],
      ["max-content", "css-intrinsic-size"], ["system-ui", "css-sytem-ui"],
      ["ui-sans-serif", "css-sytem-ui"], ["ui-serif", "css-sytem-ui"],
      ["ui-monospace", "css-sytem-ui"], ["ui-rounded", "css-sytem-ui"]]) {
      if (v.includes(kw)) out.push(slug);
    }
    if (/\binitial\b/.test(v)) out.push("css-unit-initial");
    return out.filter(Boolean);
  }

  scanDecls(decls, where, tag, ctx = null) {
    const hasBgcolor = decls.some((p) => p.prop === "background-color" || (p.prop === "background" &&
      /#[0-9a-f]{3,8}\b/i.test(p.value) && !p.value.includes("url(") && !p.value.includes("gradient"))) ||
      (isHtmlNode(ctx) && ctx.has("bgcolor"));
    decls.forEach((d, i) => {
      this.css_decls.push([d, tag, where, ctx]);
      const ev = `${d.prop}: ${d.value}${d.important ? " !important" : ""}`;
      const sameBefore = decls.slice(0, i).filter((p) => p.prop === d.prop);
      for (const slug of this.cssValueFeatures(d.prop, d.value)) {
        // a safer declaration of the same property earlier in the block = author-provided fallback
        let fb = sameBefore.some((p) => !this.cssValueFeatures(p.prop, p.value).includes(slug));
        if (BG_SLUGS.has(slug) && hasBgcolor) fb = true;
        this.add(slug, d.line, where, ev, tag, d.prop, d.value, fb);
      }
      if (d.important) this.add("css-important", d.line, where, ev, tag, d.prop, d.raw);
    });
  }

  scanSelector(sel, line) {
    for (const pm of sel.matchAll(/(::?)([\w-]+)/g)) {
      const name = pm[2].toLowerCase();
      const el = pm[1] === "::" || ["before", "after", "first-letter", "first-line"].includes(name);
      this.add((el ? "css-pseudo-element-" : "css-pseudo-class-") + name, line, "<style>", sel);
    }
    const checks = [["css-selector-attribute", /\[/], ["css-selector-child", /\S\s*>\s*\S/],
      ["css-selector-adjacent-sibling", /\S\s*\+\s*\S/], ["css-selector-general-sibling", /\S\s*~\s*\S/],
      ["css-selector-universal", /\*/], ["css-selector-id", /#[\w-]/], ["css-selector-grouping", /,/],
      ["css-selector-descendant", /[\w\])]\s+[.#\w*[]/], ["css-selector-class", /\.[A-Za-z_]/],
      ["css-selector-type", /(^|[\s>+~,(])[a-zA-Z][\w-]*/]];
    for (const [slug, rx] of checks) if (rx.test(sel)) this.add(slug, line, "<style>", sel);
    if (/[\w\])][.#[][\w-]/.test(sel.replace(/:[\w-]+(\([^)]*\))?/g, ""))) {
      this.add("css-selector-chaining", line, "<style>", sel);
    }
  }

  scanStyleBlock(s) {
    const { text, line, offset } = s;
    for (const m of text.matchAll(/\/\*/g)) {
      this.add("css-comments", line + (text.slice(0, m.index).match(/\n/g) || []).length, "<style>", "/* … */");
    }
    for (const r of parseCss(text, offset, line)) {
      if (r.kind === "at") {
        this.add("css-at-" + r.name, r.line, "<style>", `@${r.name} ${r.prelude || ""}`.trim());
        if (r.name === "media") {
          for (const [feat, slug] of Object.entries(MEDIA_FEATURES)) {
            if (new RegExp(String.raw`\(\s*(min-|max-)?` + escapeRe(feat) + String.raw`\b`).test(r.prelude || "")) {
              this.add(slug, r.line, "<style>", `@media ${r.prelude}`);
            }
          }
        }
        if (r.name === "keyframes" || r.name === "-webkit-keyframes") {
          this.add("css-at-keyframes", r.line, "<style>", `@keyframes ${r.prelude}`);
        }
        if (r.name !== "font-face") this.scanDecls(r.decls, "<style>", null, r);
        continue;
      }
      this._in_media = r.parents.some((p) => p.startsWith("@media"));
      if (r.name === "nested") this.add("css-nesting", r.line, "<style>", r.selector);
      for (const sel of r.selector.split(",")) this.scanSelector(sel.trim(), r.line);
      const sels = r.selector.split(",");
      this.scanDecls(r.decls, "<style>", selectorSubjectTag(sels[sels.length - 1]), r);
      this._in_media = false;
    }
  }

  // -- HTML
  _run() {
    const d = this.doc;
    if (d.decls.some((x) => x.toLowerCase().trim().startsWith("doctype html") && !x.toLowerCase().includes("public"))) {
      this.add("html-doctype", 1, "html", "<!DOCTYPE html>");
    }
    for (const [, line] of d.regular_comments()) this.add("html-comments", line, "html", "<!-- … -->");
    for (const s of d.styles) this.scanStyleBlock(s);
    for (const n of d.nodes) {
      const { tag, line } = n;
      const ev = `<${tag}>`;
      if (hasOwn(TAG_MAP, tag)) this.add(TAG_MAP[tag], line, "html", ev, tag);
      else if (this.idx.has(tag) && this.idx.get(tag).startsWith("html-")) this.add(this.idx.get(tag), line, "html", ev, tag);
      if (tag === "input") {
        const t = (n.get("type") || "text").toLowerCase();
        this.add("html-input-" + t, line, "html", `<input type="${t}">`, tag);
      }
      if (tag === "button") {
        const t = (n.get("type") || "submit").toLowerCase();
        this.add("html-button-" + t, line, "html", `<button type="${t}">`, tag);
      }
      if (tag === "meta" && ["color-scheme", "supported-color-schemes"].includes((n.get("name") || "").toLowerCase())) {
        this.add("html-meta-color-scheme", line, "html", `<meta name="${n.get("name")}">`, tag);
      }
      if (tag === "a" || tag === "area") {
        const href = (n.get("href") || "").trim();
        if (href.startsWith("#") && href.length > 1) this.add("html-anchor-links", line, "html", `href="${cpSlice(href, 0, 40)}"`, tag);
        if (href.toLowerCase().startsWith("mailto:")) this.add("html-mailto-links", line, "html", "mailto:", tag);
      }
      for (const key of ["src", "background", "srcset", "poster"]) {
        const src = (n.get(key) || "").trim();
        if (!src) continue;
        if (src.startsWith("data:image")) {
          this.add("image-base64", line, "html", `${key}=data:image…`, tag);
          const mm = /^data:image\/(\w+)/.exec(src);
          if (mm) this.add(IMG_EXT[mm[1].toLowerCase()], line, "html", `data:image/${mm[1]}`, tag);
          continue;
        }
        for (const url of src.split(/,\s+/)) {
          const sp = splitWs(url);
          const u = sp.length ? sp[0] : "";
          const mm = /\.(\w{2,4})(\?|#|$)/.exec(u);
          if (mm && hasOwn(IMG_EXT, mm[1].toLowerCase())) {
            this.add(IMG_EXT[mm[1].toLowerCase()], line, "html", `${key}=…${cpSlice(u, -50)}`, tag);
          }
        }
      }
      for (const [k, v] of n.attrs) {
        if (hasOwn(ATTR_MAP, k)) this.add(ATTR_MAP[k], line, "html", `${k}="${cpSlice(v || "", 0, 24)}" on <${tag}>`, tag);
        else if ((k === "width" || k === "height") && ["img", "table", "td", "th", "tr", "col"].includes(tag)) {
          this.add("html-" + k, line, "html", `${k}="${v === null ? "None" : v}" on <${tag}>`, tag);
        }
      }
      const style = n.get("style");
      if (style) {
        if (style.includes("/*")) this.add("css-comments", line, "style=", "/* … */ in style attribute", tag);
        this.scanDecls(parseDecls(blankComments(style), 0, line), "style=", tag, n);
      }
    }
    // url() images in CSS
    for (const [dcl, tag, where] of this.css_decls) {
      for (const mm of dcl.value.matchAll(/url\(\s*['"]?([^'")]+)/g)) {
        const u = mm[1];
        if (u.startsWith("data:image")) this.add("image-base64", dcl.line, where, "url(data:image…)", tag);
        const ext = /\.(\w{2,4})(\?|#|$)/.exec(u);
        if (ext && hasOwn(IMG_EXT, ext[1].toLowerCase())) {
          this.add(IMG_EXT[ext[1].toLowerCase()], dcl.line, where, `url(…${cpSlice(u, -40)})`, tag);
        }
      }
    }
    // <body> only matters when it carries presentation
    const bodies = d.find("body");
    if (bodies.length) {
      const b = bodies[0];
      const st = (b.get("style") || "").toLowerCase();
      if (["bgcolor", "background", "text", "link"].some((a) => b.has(a)) || /(background|color|font|width|text-align)/.test(st)) {
        this.occ.set("html-body", [{ line: b.line, where: "html", snippet: "<body> with style/bgcolor/class",
          tag: "body", prop: null, value: null }]);
      } else {
        this.occ.delete("html-body");
      }
    }
  }
}

// --------------------------------------------------------------------------- scoped notes

/**
 * Extract an element or value scope from a partial-support note.
 * Returns {kind: 'only_tags'|'not_tags'|'not_values'|'negative', items: Set} or null.
 */
export function noteScope(t) {
  let m = /[Oo]nly (?:supported|works?) on (table cells|`?<(\w+)>`? elements?|`<(\w+)>`)/.exec(t);
  if (m) {
    if (m[1] === "table cells") return { kind: "only_tags", items: new Set(["td", "th"]) };
    return { kind: "only_tags", items: new Set([m[2] || m[3]]) };
  }
  m = /(?:[Nn]ot supported|[Dd]oes(?:n't| not) work) (?:on|when applied directly to) (.+?)(?:elements?|$|\.)/.exec(t);
  if (m) {
    const tags = new Set([...m[1].matchAll(/<(\w+)>/g)].map((x) => x[1]));
    if (tags.size) return { kind: "not_tags", items: tags };
  }
  m = /[Dd]oesn't work on `<(\w+)>` elements/.exec(t);
  if (m) return { kind: "not_tags", items: new Set([m[1]]) };
  if (/[Nn]egative values (are|is) not supported/.test(t)) return { kind: "negative", items: new Set() };
  if (/Not supported with (non Google|Hotmail|Outlook)/.test(t)) return null;
  // value tokens in the negative clause
  m = /but not (.*)/.exec(t);
  let clause = m ? m[1] : null;
  if (clause === null) {
    m = /^(.*?)\b(?:values? (?:is|are) not supported|is not supported|are not supported|not supported)/.exec(t);
    clause = m ? m[1] : null;
  }
  if (clause) {
    let toks = new Set([...clause.matchAll(/`([^`]+)`/g)].map((x) => x[1].trim().toLowerCase()));
    toks = new Set([...toks].filter((x) => !x.includes("<") && !x.includes(" ") && [...x].length < 30));
    if (toks.size) return { kind: "not_values", items: toks };
  }
  return null;
}

const NONE_NEUTRAL = /^(outline|border(-\w+)*|box-shadow|text-shadow|background-image|list-style(-image)?|max-width|max-height|transform|filter|animation|transition)$/;
const ZERO = /^\s*(0(px|em|rem|%|pt)?\s*)+$/;

export function violates(scope, occ) {
  if (scope === null) return null;
  if (occ.value !== null && occ.value !== undefined && ZERO.test(occ.value || "")) return false; // a zero reset loses nothing when ignored
  const tag = (occ.tag || "").toLowerCase() || null;
  if (scope.kind === "only_tags") return tag === null ? null : !scope.items.has(tag);
  if (scope.kind === "not_tags") return tag === null ? null : scope.items.has(tag);
  const val = (occ.value || "").toLowerCase();
  if (!occ.prop) return null;
  if (scope.kind === "negative") return /(^|[\s(,])-\d/.test(val);
  if (scope.kind === "not_values") {
    for (const tok of scope.items) {
      if (hasOwn(core.SHORT_PLATFORM, tok) || tok === occ.prop) continue;
      if (/^(r?em|px|%|v[hw]|vmin|vmax|ch|ex|pt)$/.test(tok)) {
        if (new RegExp(String.raw`\d` + escapeRe(tok) + String.raw`(?![\w])`).test(val)) return true;
      } else if (new RegExp(String.raw`(?<![\w-])` + escapeRe(tok) + String.raw`(?![\w-])`).test(val)) {
        return true;
      }
    }
    return false;
  }
  return null;
}

// --------------------------------------------------------------------------- analysis

export const SEV_RANK = { error: 3, warning: 2, info: 1 };

function fixFor(slug) {
  const fx = core.fixes()[slug];
  if (!hasOwn(core.fixes(), slug)) return null;
  return fx && typeof fx === "object" && !Array.isArray(fx) ? (fx.fix ?? null) : fx;
}

function byNotes(by, key) {
  for (const k of "yanu") for (const [fam, plat, , ns] of by[k] || []) if (pk(fam, plat) === key) return ns;
  return [];
}

export function gradeFeature(slug, occs, targets, msoText, html) {
  const f = core.features()[slug];
  let by = core.supportByClient(f, targets);
  if (occs.length && occs.every((o) => o.in_media) && slug !== "css-at-media") {
    const media = core.features()["css-at-media"];
    const noMedia = new Set(targets.filter(([fa, pl]) => media && (core.latest(media, fa, pl) || [0, "u"])[1] === "n")
      .map(([fa, pl]) => pk(fa, pl)));
    const nb = {};
    for (const k of Object.keys(by)) nb[k] = by[k].filter((e) => !noMedia.has(pk(e[0], e[1])));
    by = nb;
  }
  const destructive = core.destructiveNotes(f);
  const notes = f.notes_by_num || {};
  const note = (num) => (hasOwn(notes, num) ? notes[num] : "");
  const fail = new Map();
  const partial = new Map();
  const collateral = new Map();
  const scoped = new Map();
  for (const [fam, plat, , ns] of by.n) fail.set(pk(fam, plat), ns);
  for (const [fam, plat, , ns] of by.a) {
    let eff = null; // null = unknown scope -> partial; true = violated -> fail; false = not affected
    for (const num of ns) {
      const sc = noteScope(note(num));
      if (sc === null) continue;
      const results = occs.map((o) => violates(sc, o));
      if (results.some((r) => r === true)) {
        eff = true;
        const k = pk(fam, plat);
        if (!scoped.has(k)) scoped.set(k, []);
        scoped.get(k).push(num);
      } else if (eff === null && results.length && results.every((r) => r === false)) {
        eff = false;
      }
    }
    if (eff === true) fail.set(pk(fam, plat), ns);
    else if (eff === null) partial.set(pk(fam, plat), ns);
  }
  for (const [fam, plat, , ns] of [...by.n, ...by.a]) {
    for (const num of ns) {
      if (destructive.has(num)) {
        const cond = DESTRUCTIVE_CONDITIONS[slug];
        if (!cond || cond(occs, note(num))) collateral.set(pk(fam, plat), note(num));
      }
    }
  }
  let fallback = null;
  if (hasOwn(FALLBACKS, slug)) {
    const [rx, kind] = FALLBACKS[slug];
    if (rx === "" || (msoText && new RegExp(rx, "i").test(msoText))) fallback = kind;
  }
  if (hasOwn(GLOBAL_FALLBACKS, slug)) {
    const [rx, kind] = GLOBAL_FALLBACKS[slug];
    if (new RegExp(rx, "i").test(html)) fallback = kind;
  }
  const covered = fallback ? [...fail.keys()].filter((k) => core.CLASSIC_OUTLOOK.has(k)) : [];
  const coveredSet = new Set(covered);
  const majorFail = [...fail.keys()].filter((k) => core.MAJOR.has(k) && !coveredSet.has(k));
  const anyFail = [...fail.keys()].filter((k) => !coveredSet.has(k));
  const majorColl = [...collateral.keys()].filter((k) => core.MAJOR.has(k));

  const neutralValues = occs.length > 0 && occs.every((o) => o.prop && (
    ZERO.test(o.value || "x") ||
    /^\s*(auto|inherit|initial|unset|normal)\s*$/.test(o.value || "") ||
    (/^\s*none\s*$/.test(o.value || "") && NONE_NEUTRAL.test(o.prop))));
  const enhancement = ENHANCEMENT.has(slug) || (occs.length > 0 && occs.every((o) => o.prop && DECORATIVE_PROPS.test(o.prop)));
  const authorFallback = occs.length > 0 && occs.every((o) => o.fallback);
  let sev;
  if (majorColl.length) sev = "error";
  else if (collateral.size) sev = "warning";
  else if (majorFail.length) sev = enhancement || authorFallback ? "warning" : "error";
  else if (anyFail.length) sev = enhancement || authorFallback ? "info" : "warning";
  else if (partial.size || covered.length) sev = "info";
  else return null;
  if (STRUCTURAL.has(slug) && !collateral.size && sev !== "info") sev = majorFail.length ? "warning" : "info";
  let msgBitsExtra = null;
  if ((NEUTRAL.has(slug) || neutralValues) && !collateral.size) {
    sev = "info";
    if (neutralValues && anyFail.length) msgBitsExtra = "only reset/neutral values (0, auto) are used, so being ignored is harmless";
  }

  const toEntries = (pairs) => [...pairs].map(([k, ns]) => {
    const [a, b] = unpk(k);
    return [a, b, "", [...ns]];
  });
  const labels = (pairs) => (pairs.size ? core.compress(toEntries(pairs), targets) : "");
  const pick = (ks) => new Map(ks.map((k) => [k, fail.get(k)]));

  const usedNotes = new Set();
  for (const d of [fail, partial]) for (const v of d.values()) for (const x of v) usedNotes.add(x);
  for (const k of collateral.keys()) for (const x of byNotes(by, k)) if (destructive.has(x)) usedNotes.add(x);
  const msgBits = [];
  if (collateral.size) {
    msgBits.push("COLLATERAL: makes " + core.compress([...collateral.keys()].map((k) => [...unpk(k), "", []]), targets) +
      " drop surrounding CSS");
  }
  if (majorFail.length) msgBits.push("FAILS in major: " + labels(pick(majorFail)));
  const minorFail = anyFail.filter((k) => !majorFail.includes(k));
  if (minorFail.length) msgBits.push((majorFail.length ? "fails in minor: " : "fails only in minor clients: ") + labels(pick(minorFail)));
  if (covered.length) msgBits.push(`Outlook Windows covered by ${fallback}`);
  if (msgBitsExtra) msgBits.push(msgBitsExtra);
  if (authorFallback && anyFail.length) msgBits.push("a fallback declaration is present, so failing clients degrade gracefully");
  if (partial.size) {
    const mp = new Map([...partial].filter(([k]) => core.MAJOR.has(k)));
    const rest = new Map([...partial].filter(([k]) => !core.MAJOR.has(k)));
    if (mp.size) msgBits.push("partial in major: " + labels(mp));
    if (rest.size) msgBits.push("partial in minor: " + labels(rest));
  }
  const lab = (k) => core.label(...unpk(k));
  return {
    type: "feature", id: slug, slug, severity: sev, title: f.title,
    category: f.category, enhancement: Boolean(enhancement), author_fallback: authorFallback,
    message: msgBits.join("; "),
    clients: {
      fail: anyFail.map(lab),
      partial: [...partial.keys()].map(lab),
      collateral: [...collateral.keys()].map(lab),
      covered_by_fallback: covered.map(lab),
    },
    client_keys: sorted(new Set([...anyFail, ...partial.keys(), ...collateral.keys()].map((k) => unpk(k).join("/")))),
    scoped: ordered([...scoped].map(([k, v]) => [lab(k), v])),
    notes: ordered(keys(notes).filter((k) => usedNotes.has(k)).map((k) => [k, notes[k]])),
    occurrences: occs.slice(0, 8).map((o) => ({ line: o.line, where: o.where, snippet: o.snippet })),
    occurrence_count: occs.length,
    fallback_detected: fallback,
    fix: fixFor(slug),
    url: f.url,
  };
}

/** <!-- caniemail-ignore: css-gap, img-alt --> anywhere in the HTML suppresses those ids. */
function applyInlineIgnores(issues, html) {
  const ids = new Set();
  for (const m of html.matchAll(/caniemail-ignore\s*:\s*([^>]*?)-->/g)) {
    for (const x of m[1].split(",")) if (x.trim()) ids.add(x.trim());
  }
  return issues.filter((i) => !ids.has(i.id));
}

export function analyze(html, targets, ignore = new Set(), meta = null) {
  const det = new Detector(html);
  const mso = det.doc.mso_text();
  let issues = [];
  const safe = [];
  for (const [slug, occs] of det.occ) {
    if (ignore.has(slug)) continue;
    const g = gradeFeature(slug, occs, targets, mso, html);
    if (g) issues.push(g);
    else safe.push(core.features()[slug].title);
  }
  for (const r of runRules(det, targets, meta || {})) if (!ignore.has(r.id)) issues.push(r);
  issues = applyInlineIgnores(issues, html);
  issues.sort((a, b) => (SEV_RANK[b.severity] - SEV_RANK[a.severity]) ||
    (Number(a.type !== "rule") - Number(b.type !== "rule")) || cmp(a.title.toLowerCase(), b.title.toLowerCase()));
  const counts = {};
  for (const s of Object.keys(SEV_RANK)) counts[s] = issues.filter((i) => i.severity === s).length;
  return {
    summary: { errors: counts.error, warnings: counts.warning, infos: counts.info,
      size_bytes: utf8Len(html), features_detected: det.occ.size,
      targets: targets.length, has_mso_fallbacks: det.doc.mso_blocks().length > 0 },
    issues,
    safe_features: sorted(safe),
    _detector: det,
  };
}
