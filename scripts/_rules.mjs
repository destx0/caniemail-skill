// Client quirk rules: problems that aren't a single caniemail feature but reliably break or
// degrade emails in specific clients. Each rule declares which clients it affects so
// `diagnose --client gmail` only shows the relevant ones. Node port of _rules.py.
//
// Sources: caniemail notes (cited by slug), hteumeuleu/email-bugs, and long-standing
// email-development practice (marked source="practice").
import * as core from "./_core.mjs";
import { GENERIC_FONTS, SYSTEM_FONTS } from "./_analyze.mjs";
import { parseCss } from "./_doc.mjs";
import { cpLen, cpSlice, pk, pyFixed, sorted, strip, utf8Len } from "./_py.mjs";

const MOBILE = [["apple-mail", "ios"], ["gmail", "ios"], ["gmail", "android"], ["outlook", "ios"],
  ["outlook", "android"], ["yahoo", "ios"], ["yahoo", "android"], ["samsung-email", "android"]];
const GMAIL = ["desktop-webmail", "ios", "android", "mobile-webmail"].map((p) => ["gmail", p]);
const OUTLOOK_WIN = [["outlook", "windows"], ["outlook", "windows-mail"]];
const ALL = null; // every targeted client

export const RULES = [];
const rule = (id, title, clients, source, fn) => RULES.push({ id, title, clients, fn, source });

function absoluteOk(u) {
  u = u.trim();
  return !u || /^(https?:|mailto:|tel:|sms:|cid:|data:|#|\/\/)/i.test(u) ||
    /\{\{|\{%|\*\||%%|\[\[|\$\{|<%|\{\$|@\{/.test(u);
}

const fontList = (stack) => stack.split(",").filter((f) => f.trim()).map((f) => strip(f.trim(), "'\"").toLowerCase());
const kb = (n) => pyFixed(n / 1024, 1);

// --------------------------------------------------------------------------- rules

rule("gmail-clipping", "Email over 102 KB gets clipped by Gmail", GMAIL, "practice", (det) => {
  const size = utf8Len(det.html);
  if (size > 102 * 1024) {
    return ["error", `HTML is ${kb(size)} KB. Gmail shows '[Message clipped]' above ~102 KB and hides the rest (incl. unsubscribe link and tracking pixel).`, []];
  }
  if (size > 90 * 1024) {
    return ["warning", `HTML is ${kb(size)} KB, close to Gmail's ~102 KB clipping limit. ESP link tracking usually adds more.`, []];
  }
  return null;
});

rule("gmail-style-16kb", "<style> block over 16 KB is dropped by Gmail", GMAIL, "caniemail:html-style#6", (det) => {
  const big = det.doc.styles.filter((s) => utf8Len(s.text) > 16 * 1024);
  if (big.length) {
    return ["error", "Gmail limits a <style> element to 16 KB; larger blocks are ignored. Split it, purge unused CSS, or inline.",
      big.map((s) => ({ line: s.line, snippet: `<style> ${kb(cpLen(s.text))} KB` }))];
  }
  return null;
});

rule("style-in-body", "<style> inside <body>", GMAIL, "caniemail:html-style#1", (det) => {
  const bad = det.doc.styles.filter((s) => s.node.inside("body"));
  if (bad.length) {
    return ["warning", "Gmail ignores <style> elements inside <body>. Move them into <head>.",
      bad.map((s) => ({ line: s.line, snippet: "<style> in <body>" }))];
  }
  return null;
});

rule("gmail-non-google-accounts", "Styling depends on <style> classes (lost in Gmail apps with non-Google accounts)",
  [["gmail", "ios"], ["gmail", "android"], ["samsung-email", "android"]], "caniemail:html-style#2", (det) => {
    const classRules = new Map();
    for (const s of det.doc.styles) {
      for (const r of parseCss(s.text, s.offset, s.line)) {
        if (r.kind === "style" && !r.parents.length && r.decls.length) {
          for (const m of r.selector.matchAll(/\.([\w-]+)/g)) classRules.set(m[1], r.line);
        }
      }
    }
    const hits = [];
    for (const n of det.doc.nodes) {
      const cls = [...n.classes()].filter((c) => classRules.has(c));
      if (cls.length && !n.get("style")) {
        hits.push({ line: n.line, snippet: `<${n.tag} class="${sorted(cls).join(" ")}"> has no inline style` });
      }
    }
    if (hits.length) {
      return ["warning", `${hits.length} element(s) are styled only through <style> class rules. Gmail apps showing ` +
        "non-Google accounts (Outlook.com/Yahoo/IMAP) drop <style>, as do some webmails. " +
        "Inline critical styles: run autofix.py --inline.", hits.slice(0, 10)];
    }
    return null;
  });

rule("relative-url", "Relative URL (images/links will not load)", ALL, "practice", (det) => {
  const hits = [];
  for (const n of det.doc.nodes) {
    for (const attr of ["src", "href", "background", "poster"]) {
      const v = n.get(attr);
      if (v !== null && attr === "href" && (n.tag === "base" || n.tag === "link")) continue;
      if (v !== null && !absoluteOk(v)) hits.push({ line: n.line, snippet: `<${n.tag} ${attr}="${cpSlice(v, 0, 60)}">` });
    }
  }
  for (const [d] of det.css_decls) {
    for (const m of d.value.matchAll(/url\(\s*['"]?([^'")]+)/g)) {
      if (!absoluteOk(m[1])) hits.push({ line: d.line, snippet: `url(${cpSlice(m[1], 0, 60)})` });
    }
  }
  if (hits.length) {
    return ["error", "Email has no base URL: every image, background and link must be an absolute https:// URL.", hits.slice(0, 15)];
  }
  return null;
});

rule("img-missing-width", "<img> without a width attribute", OUTLOOK_WIN, "practice", (det) => {
  const hits = det.doc.find("img").filter((n) => !n.has("width"))
    .map((n) => ({ line: n.line, snippet: `<img src="…${cpSlice(n.get("src") || "", -40)}">` }));
  if (hits.length) {
    return ["warning", "Classic Outlook ignores CSS width on <img> (caniemail css-width#1) and renders images at their " +
      "file size, which blows out layouts for 2x/retina images. Add a numeric width attribute " +
      "(e.g. width=\"600\") plus style=\"width:100%;max-width:600px;height:auto\" for responsiveness.", hits.slice(0, 15)];
  }
  return null;
});

rule("img-missing-alt", "<img> without alt text", ALL, "practice", (det) => {
  const hits = det.doc.find("img").filter((n) => !n.has("alt"))
    .map((n) => ({ line: n.line, snippet: `<img src="…${cpSlice(n.get("src") || "", -40)}">` }));
  if (hits.length) {
    return ["warning", "Images are blocked by default in classic Outlook, many corporate setups and when users disable " +
      "images. Missing alt shows an empty box or the file name. Add alt=\"…\" (alt=\"\" for spacers).", hits.slice(0, 15)];
  }
  return null;
});

rule("bg-image-no-color", "Background image without a fallback background colour", ALL, "practice", (det) => {
  const hits = [];
  for (const n of det.doc.nodes) {
    const style = (n.get("style") || "").toLowerCase();
    const hasImg = style.includes("url(") || n.has("background");
    if (hasImg && !style.includes("background-color") && !n.has("bgcolor") && !/background\s*:[^;]*#[0-9a-f]{3,8}/.test(style)) {
      hits.push({ line: n.line, snippet: `<${n.tag}> background image, no bgcolor` });
    }
  }
  if (hits.length) {
    return ["warning", "When images are blocked or the background image is unsupported (classic Outlook without VML, " +
      "some Gmail/Yahoo cases), text over it may become unreadable. Add bgcolor=\"#xxxxxx\" and " +
      "background-color with a colour close to the image.", hits.slice(0, 10)];
  }
  return null;
});

rule("vml-namespace", "VML used without xmlns:v / xmlns:o on <html>", OUTLOOK_WIN, "practice", (det) => {
  const mso = det.doc.mso_text();
  if (/<v:\w/.test(mso)) {
    const htmlNodes = det.doc.find("html");
    const attrs = new Set(htmlNodes.length ? htmlNodes[0].attrs.map(([k]) => k) : []);
    const missing = ["xmlns:v", "xmlns:o"].filter((x) => !attrs.has(x));
    if (missing.length) {
      return ["error", "VML shapes (buttons/backgrounds) do not render in classic Outlook unless <html> declares " +
        'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office". ' +
        `Missing: ${missing.join(", ")}.`, [{ line: 1, snippet: "<html …>" }]];
    }
  }
  return null;
});

rule("outlook-dpi-scaling", "No Office PixelsPerInch setting (120 DPI scaling)", OUTLOOK_WIN, "practice", (det) => {
  if (!/PixelsPerInch/i.test(det.doc.mso_text()) && det.doc.find("table").length) {
    return ["warning", "On Windows with 120/144 DPI display scaling, classic Outlook rescales some widths but not others " +
      "(images vs. tables), breaking layouts. Add in <head>: <!--[if mso]><noscript><xml>" +
      "<o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch>" +
      "</o:OfficeDocumentSettings></xml></noscript><![endif]--> and use xmlns:o on <html>.", []];
  }
  return null;
});

rule("meta-charset", "No charset declaration", ALL, "practice", (det) => {
  const ok = det.doc.find("meta").some((n) => n.get("charset") !== null || (n.get("content") || "").toLowerCase().includes("charset"));
  if (!ok) {
    return ["warning", 'Declare the encoding: <meta http-equiv="Content-Type" content="text/html; charset=UTF-8"> ' +
      "(some clients garble non-ASCII characters, quotes and emoji otherwise).", []];
  }
  return null;
});

rule("meta-viewport", "No viewport meta tag", MOBILE, "practice", (det) => {
  if (!det.doc.find("meta").some((n) => (n.get("name") || "").toLowerCase() === "viewport")) {
    return ["warning", 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so mobile clients ' +
      "don't zoom out the email and media queries apply.", []];
  }
  return null;
});

rule("apple-reformatting", "Apple Mail may auto-resize the layout", [["apple-mail", "ios"]], "practice", (det) => {
  if (!det.doc.find("meta").some((n) => (n.get("name") || "").toLowerCase() === "x-apple-disable-message-reformatting")) {
    return ["info", 'Add <meta name="x-apple-disable-message-reformatting"> to stop Apple Mail iOS from scaling the ' +
      "email. Also consider a[x-apple-data-detectors] styles so auto-linked dates/addresses keep your colours.", []];
  }
  return null;
});

rule("font-stack-generic", "font-family without a generic fallback", ALL, "practice", (det) => {
  const hits = [];
  for (const [d] of det.css_decls) {
    if (d.prop === "font-family" || (d.prop === "font" && d.value.includes(","))) {
      let stack = d.value;
      if (d.prop !== "font-family") {
        const sp = d.value.indexOf(" ");
        stack = sp === -1 ? d.value : d.value.slice(sp + 1);
      }
      const fonts = fontList(stack);
      if (fonts.length && !fonts.some((f) => GENERIC_FONTS.has(f)) && !fonts.some((f) => f === "inherit" || f === "initial")) {
        hits.push({ line: d.line, snippet: `${d.prop}: ${cpSlice(d.value, 0, 60)}` });
      }
    }
  }
  if (hits.length) {
    return ["warning", "End every font stack with a generic family (sans-serif / serif / monospace) so clients " +
      "without your font don't fall back to their own default (often Times New Roman).", hits.slice(0, 10)];
  }
  return null;
});

rule("outlook-webfont-fallback", "Web font first in stack (classic Outlook falls back to Times New Roman)", OUTLOOK_WIN, "practice", (det) => {
  const hits = [];
  for (const [d] of det.css_decls) {
    if (d.prop === "font-family") {
      const fonts = fontList(d.value);
      if (fonts.length && !SYSTEM_FONTS.has(fonts[0])) hits.push({ line: d.line, snippet: `font-family: ${cpSlice(d.value, 0, 60)}` });
    }
  }
  if (hits.length && !/mso-font-alt|font-family/i.test(det.doc.mso_text()) && !det.html.includes("mso-font-alt")) {
    return ["warning", "When the first font in a stack is a web font, classic Outlook ignores the rest of the stack and " +
      "renders Times New Roman. Add an Outlook-only override in <head>: <!--[if mso]><style>" +
      "body, table, td, p, a, span { font-family: Arial, sans-serif !important; }</style><![endif]-->, " +
      "or wrap @font-face/@import in <!--[if !mso]><!-->…<!--<![endif]-->.", hits.slice(0, 10)];
  }
  return null;
});

rule("mso-line-height", "line-height without mso-line-height-rule", OUTLOOK_WIN, "caniemail:css-line-height#1", (det) => {
  if (det.html.includes("mso-line-height-rule")) return null;
  const hits = det.css_decls.filter(([d]) => d.prop === "line-height" && /\d(px|pt)/.test(d.value))
    .map(([d]) => ({ line: d.line, snippet: `line-height: ${d.value}` }));
  if (hits.length) {
    return ["info", "Classic Outlook treats px line-heights inconsistently (caniemail css-line-height#1). Add " +
      "mso-line-height-rule:exactly; before line-height on text cells and spacers.", hits.slice(0, 8)];
  }
  return null;
});

rule("important-syntax", "!important written in a way some clients drop", [...OUTLOOK_WIN, ...GMAIL], "caniemail:css-important#1,#4", (det) => {
  const hits = [];
  for (const [d] of det.css_decls) {
    const raw = d.raw;
    if (/!\s*IMPORTANT|!\s*Important/.test(raw)) hits.push({ line: d.line, snippet: cpSlice(raw, 0, 60) + "  (Gmail: lowercase only)" });
    else if (/[^\s]!important/.test(raw)) hits.push({ line: d.line, snippet: cpSlice(raw, 0, 60) + "  (Outlook: needs a space before)" });
  }
  if (hits.length) return ["warning", "Write ' !important' (lowercase, with a space before it). autofix.py normalises this.", hits.slice(0, 10)];
  return null;
});

rule("table-reset", "Layout <table> without cellpadding/cellspacing/border reset", OUTLOOK_WIN, "practice", (det) => {
  const hits = det.doc.find("table").filter((n) => !(n.has("cellpadding") && n.has("cellspacing")))
    .map((n) => ({ line: n.line, snippet: "<table> missing " + ["cellpadding", "cellspacing", "border"].filter((a) => !n.has(a)).join(", ") }));
  if (hits.length) {
    return ["info", 'Add role="presentation" cellpadding="0" cellspacing="0" border="0" to layout tables; default ' +
      "cell spacing/padding create unexpected gaps (notably in classic Outlook).", hits.slice(0, 10)];
  }
  return null;
});

rule("div-layout", "Div-based layout with no table structure", OUTLOOK_WIN, "caniemail:css-width#1", (det) => {
  if (det.doc.find("table").length) return null;
  const sized = det.doc.find("div").filter((n) => /(max-)?width\s*:/.test(n.get("style") || ""));
  if (sized.length) {
    return ["error", "No <table> in the email. Classic Outlook ignores width/max-width on <div> (caniemail " +
      "css-width#1, css-max-width), so the layout stretches or collapses. Use a centred " +
      "<table role=\"presentation\" width=\"600\"> wrapper or MSO ghost tables around divs.",
    sized.slice(0, 5).map((n) => ({ line: n.line, snippet: `<div style="${cpSlice(n.get("style") || "", 0, 50)}">` }))];
  }
  return null;
});

rule("dark-mode-unhandled", "No dark-mode handling", [["gmail", "ios"], ["gmail", "android"], ["outlook", "outlook-com"],
  ["outlook", "ios"], ["outlook", "android"], ["outlook", "windows"],
  ["apple-mail", "ios"], ["apple-mail", "macos"]], "practice", (det) => {
  if (det.html.includes("prefers-color-scheme") || det.html.toLowerCase().includes('name="color-scheme"')) return null;
  return ["info", "Dark mode isn't addressed. Gmail apps and Outlook apps/Outlook.com partially or fully invert colours; " +
    "Apple Mail applies dark mode when color-scheme allows it. Use logos with transparent background " +
    "plus a light outline/glow, avoid pure #000/#fff text-on-image, and optionally add " +
    "<meta name=\"color-scheme\" content=\"light dark\"> + @media (prefers-color-scheme: dark) overrides.", []];
});

rule("yahoo-first-head", "Single <head> with <style> (Yahoo/AOL mobile drop the first head)",
  [["yahoo", "ios"], ["yahoo", "android"], ["aol", "ios"], ["aol", "android"]], "caniemail:html-style#3", (det) => {
    const heads = det.doc.find("head");
    if (heads.length === 1 && det.doc.styles.some((s) => s.node.inside("head"))) {
      return ["info", "caniemail notes that Yahoo/AOL mobile apps remove the first <head>, so its <style> is lost. If your " +
        "mobile styles matter there, add an empty <head></head> before the real one or duplicate critical " +
        "<style> in a second <head>. Inline styles are unaffected.", []];
    }
    return null;
  });

rule("http-images", "Images over plain http://", ALL, "practice", (det) => {
  const hits = det.doc.find("img").filter((n) => (n.get("src") || "").toLowerCase().startsWith("http://"))
    .map((n) => ({ line: n.line, snippet: cpSlice(n.get("src") || "", 0, 60) }));
  if (hits.length) return ["info", "Serve images over https://. Some clients/proxies block or warn on insecure content.", hits.slice(0, 8)];
  return null;
});

rule("display-none-no-mso-hide", "display:none without mso-hide:all", OUTLOOK_WIN, "caniemail:css-display-none#1", (det) => {
  const hits = det.css_decls.filter(([d, , where]) => d.prop === "display" && d.value.trim().toLowerCase().startsWith("none") && where === "style=")
    .map(([d]) => ({ line: d.line, snippet: "display:none" }));
  if (hits.length && !det.html.includes("mso-hide")) {
    return ["warning", "Classic Outlook doesn't inherit display:none onto nested tables (caniemail css-display-none#1). " +
      "Add mso-hide:all alongside display:none (and wrap mobile-only content in <!--[if !mso]><!-->).", hits.slice(0, 8)];
  }
  return null;
});

// --------------------------------------------------------------------------- runner

function targetsHit(ruleClients, targets) {
  if (ruleClients === null) return targets.map((t) => [...t]);
  const tset = new Set(targets.map(([f, p]) => pk(f, p)));
  return ruleClients.filter(([f, p]) => tset.has(pk(f, p)));
}

export function runRules(det, targets, meta) {
  const out = [];
  for (const r of RULES) {
    const hitClients = targetsHit(r.clients, targets);
    if (!hitClients.length) continue;
    const res = r.fn(det, meta);
    if (!res) continue;
    const [sev, msg, occ] = res;
    out.push({
      type: "rule", id: r.id, slug: null, severity: sev, title: r.title,
      message: msg,
      clients: { fail: r.clients ? hitClients.map(([a, b]) => core.label(a, b)) : ["all clients"],
        partial: [], collateral: [], covered_by_fallback: [] },
      client_keys: sorted(new Set(hitClients.map(([a, b]) => `${a}/${b}`))),
      notes: {}, occurrences: occ, occurrence_count: occ.length,
      fallback_detected: null, fix: null, source: r.source, url: null,
    });
  }
  return out;
}
