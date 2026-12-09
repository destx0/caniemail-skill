// Shared core for the caniemail skill scripts: data loading, client targeting, support
// lookup, severity model and input loading (HTML or MJML). Node port of _core.py.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CliError, entries, hasOwn, keys, markFloats, parseJSON, pk, pyRoundN, sorted, sortedBy, strip, values,
} from "./_py.mjs";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SKILL = path.dirname(HERE);
export const DATA = path.join(SKILL, "data");

const cache = new Map();

export function load(name) {
  if (!cache.has(name)) {
    const p = path.join(DATA, name);
    cache.set(name, existsSync(p) ? parseJSON(readFileSync(p, "utf8")) : name !== "email-bugs.json" ? {} : []);
  }
  return cache.get(name);
}
export function clearCache() {
  cache.clear();
  INDEX = null;
  UNIVERSE = null;
}

export const features = () => load("features.json");
export const clients = () => load("clients.json");
export const quirks = () => load("quirks.json");
export const fixes = () => load("fixes.json");
export const emailBugs = () => load("email-bugs.json");

// --------------------------------------------------------------------------- clients

// Major clients: a failure here is an ERROR (it hits a large share of real inboxes).
export const MAJOR_CLIENTS = [
  ["apple-mail", "ios"], ["apple-mail", "macos"],
  ["gmail", "desktop-webmail"], ["gmail", "ios"], ["gmail", "android"],
  ["outlook", "windows"], ["outlook", "outlook-com"], ["outlook", "macos"],
  ["outlook", "ios"], ["outlook", "android"],
  ["yahoo", "desktop-webmail"], ["yahoo", "ios"], ["yahoo", "android"],
  ["samsung-email", "android"],
];
export const MAJOR = new Set(MAJOR_CLIENTS.map(([f, p]) => pk(f, p)));
export const CLASSIC_OUTLOOK = new Set([pk("outlook", "windows"), pk("outlook", "windows-mail")]);
export const isMajor = (f, p) => MAJOR.has(pk(f, p));

const OW = [["outlook", "windows"], ["outlook", "windows-mail"]];
// Friendly names agents/users type -> [family, platform-or-null]
export const ALIASES = {
  "gmail": [["gmail", null]], "google": [["gmail", null]],
  "gmail-web": [["gmail", "desktop-webmail"]], "gmail-ios": [["gmail", "ios"]],
  "gmail-android": [["gmail", "android"]], "gmail-mobile-web": [["gmail", "mobile-webmail"]],
  "outlook": [["outlook", null]], "microsoft": [["outlook", null]],
  "outlook-windows": OW, "outlook-classic": OW, "outlook-desktop": OW, "word": OW,
  "outlook.com": [["outlook", "outlook-com"]], "outlook-com": [["outlook", "outlook-com"]],
  "hotmail": [["outlook", "outlook-com"]], "new-outlook": [["outlook", "outlook-com"]],
  "office365": [["outlook", "outlook-com"], ["outlook", "windows"]],
  "outlook-mac": [["outlook", "macos"]], "outlook-ios": [["outlook", "ios"]],
  "outlook-android": [["outlook", "android"]],
  "apple": [["apple-mail", null]], "apple-mail": [["apple-mail", null]], "ios-mail": [["apple-mail", "ios"]],
  "iphone": [["apple-mail", "ios"]], "mac-mail": [["apple-mail", "macos"]],
  "yahoo": [["yahoo", null]], "aol": [["aol", null]],
  "samsung": [["samsung-email", null]], "samsung-email": [["samsung-email", null]],
  "proton": [["protonmail", null]], "protonmail": [["protonmail", null]],
  "thunderbird": [["thunderbird", null]], "fastmail": [["fastmail", null]], "hey": [["hey", null]],
  "gmx": [["gmx", null]], "web.de": [["web-de", null]], "web-de": [["web-de", null]],
  "1and1": [["ionos-1and1", null]], "ionos": [["ionos-1and1", null]],
  "orange": [["orange", null]], "sfr": [["sfr", null]], "laposte": [["laposte", null]],
  "mail.ru": [["mail-ru", null]], "mail-ru": [["mail-ru", null]], "free": [["free-fr", null]],
  "t-online": [["t-online-de", null]], "wp": [["wp-pl", null]], "rainloop": [["rainloop", null]],
};

export const SHORT_FAMILY = {
  "apple-mail": "Apple Mail", "gmail": "Gmail", "outlook": "Outlook", "yahoo": "Yahoo",
  "samsung-email": "Samsung Email", "aol": "AOL", "thunderbird": "Thunderbird",
};
export const SHORT_PLATFORM = {
  "desktop-webmail": "web", "mobile-webmail": "mobile web", "ios": "iOS", "android": "Android",
  "macos": "macOS", "windows": "Windows", "windows-mail": "Windows Mail",
  "outlook-com": "Outlook.com", "desktop-app": "desktop", "webmail": "web",
};
export const CODE_WORD = { y: "yes", a: "partial", n: "no", u: "unknown" };

const get = (o, k, d) => (hasOwn(o, k) ? o[k] : d);

export const familyName = (fam) => get(clients()?.nicenames?.family || {}, fam, fam);
export const platformName = (p) => get(clients()?.nicenames?.platform || {}, p, p);
export const shortFamily = (fam) => get(SHORT_FAMILY, fam, null) ?? familyName(fam);
export const shortPlatform = (p) => get(SHORT_PLATFORM, p, null) ?? platformName(p);

export function label(fam, plat) {
  if (fam === "outlook" && plat === "outlook-com") return "Outlook.com / new Outlook";
  if (fam === "outlook" && plat === "windows") return "Outlook Windows (classic)";
  if (fam === "outlook" && plat === "windows-mail") return "Windows Mail";
  return `${shortFamily(fam)} ${shortPlatform(plat)}`;
}

let UNIVERSE = null;
/** Every [family, platform] that appears anywhere in the data, sorted. */
export function allClientPairs() {
  if (!UNIVERSE) {
    const pairs = new Map();
    for (const f of values(features())) {
      for (const [fam, plats] of entries(f.stats)) for (const p of keys(plats)) pairs.set(pk(fam, p), [fam, p]);
    }
    UNIVERSE = sortedBy([...pairs.values()], (x) => x);
  }
  return UNIVERSE.map((x) => [...x]);
}

/** 'all' (default) | 'major' | comma list of aliases, families or family/platform. */
export function resolveClients(spec) {
  spec = (spec || "all").trim().toLowerCase();
  const universe = allClientPairs();
  if (spec === "all") return universe;
  let out = [];
  for (const item of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (item === "major" || item === "key") {
      out.push(...MAJOR_CLIENTS);
      continue;
    }
    if (item.includes("/")) {
      const k = item.indexOf("/");
      out.push([item.slice(0, k), item.slice(k + 1)]);
      continue;
    }
    const targets = get(ALIASES, item, null) || (universe.some(([f]) => f === item) ? [[item, null]] : null);
    if (!targets) {
      throw new CliError(`unknown client '${item}'. Try: gmail, outlook, outlook-windows, outlook.com, ` +
        `apple-mail, yahoo, aol, samsung, or family/platform (run caniemail.py clients)`);
    }
    for (const [fam, plat] of targets) out.push(...universe.filter(([f, p]) => f === fam && (plat === null || p === plat)));
  }
  const seen = new Set();
  const uniq = [];
  for (const t of out) {
    const k = pk(t[0], t[1]);
    if (!seen.has(k)) {
      seen.add(k);
      uniq.push([t[0], t[1]]);
    }
  }
  return uniq;
}

// --------------------------------------------------------------------------- support

export function parseValue(v) {
  const parts = String(v).split(/\s+/).filter(Boolean);
  const code = parts.length ? parts[0] : "u";
  const notes = parts.slice(1).filter((p) => p.startsWith("#")).map((p) => p.replace(/^#+/, ""));
  return [code, notes];
}

/** [version, code, [note nums]] for the latest tested version, or null if untested. */
export function latest(feature, fam, plat) {
  const famStats = get(feature.stats, fam, {});
  const versions = get(famStats, plat, null);
  if (!versions || !keys(versions).length) return null;
  const ks = keys(versions);
  const ver = ks[ks.length - 1];
  const [code, notes] = parseValue(versions[ver]);
  return [ver, code, notes];
}

/** {y: [...], a: [...], n: [...], u: [...]} of [fam, plat, version, notes]. */
export function supportByClient(feature, targets) {
  const by = { y: [], a: [], n: [], u: [] };
  for (const [fam, plat] of targets) {
    const lt = latest(feature, fam, plat);
    if (lt !== null) (by[lt[1]] ||= []).push([fam, plat, lt[0], lt[2]]);
  }
  return by;
}

export function estimatedSupport(feature) {
  const counts = { y: 0, a: 0, n: 0, u: 0 };
  for (const [fam, plats] of entries(feature.stats)) {
    for (const plat of keys(plats)) {
      const code = latest(feature, fam, plat)[1];
      counts[code] = (counts[code] || 0) + 1;
    }
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const out = {};
  for (const [k, v] of Object.entries(counts)) out[k] = pyRoundN((v * 100.0) / total, 1);
  return markFloats(out);
}

const DESTRUCTIVE = /(entire|whole)\b[^.]*?(`?style`? attribute|`?<style>`?|style tag|style block|\brule\b)/i;

/** Note numbers whose behaviour damages MORE than the feature itself. */
export function destructiveNotes(feature) {
  const nb = feature.notes_by_num || {};
  return new Set(keys(nb).filter((k) => DESTRUCTIVE.test(nb[k])));
}

/** entries: [fam, plat, ver, notes][] -> "Gmail (all) #1, Outlook Windows (classic)" */
export function compress(list, targets = null) {
  const fams = new Map();
  for (const [fam, plat, , notes] of list) {
    if (!fams.has(fam)) fams.set(fam, []);
    fams.get(fam).push([plat, notes]);
  }
  const parts = [];
  for (const [fam, plats] of fams) {
    const listed = new Set(plats.map(([p]) => p));
    let allPlats;
    if (targets && targets.length) allPlats = new Set(targets.filter(([f]) => f === fam).map(([, p]) => p));
    else allPlats = new Set(clients()?.families?.[fam]?.platforms || []);
    const name = shortFamily(fam);
    const noteS = sorted(new Set(plats.flatMap(([, ns]) => ns.map((n) => ` #${n}`)))).join("");
    if (allPlats.size && [...allPlats].every((p) => listed.has(p)) && listed.size > 1) {
      parts.push(`${name} (all)${noteS}`);
    } else {
      parts.push(plats.map(([p, ns]) => label(fam, p) + ns.map((n) => ` #${n}`).join("")).join(", "));
    }
  }
  return parts.join(", ");
}

// --------------------------------------------------------------------------- tiers (lookup verdicts)

export const TIERS = [
  ["safe", "SAFE", "Supported in every targeted client. Use freely."],
  ["partial", "USE, CHECK NOTES", "Nothing fails outright, but partial support somewhere. Read the notes."],
  ["outlook", "NEEDS OUTLOOK FALLBACK", "Fails only in classic Outlook for Windows (Word engine). Use with an MSO/VML fallback."],
  ["minor", "FAILS IN MINOR CLIENTS", "Major clients are fine; some smaller clients fail. Fine with a graceful fallback."],
  ["progressive", "PROGRESSIVE ENHANCEMENT ONLY", "Fails in some major clients. Only if the email still works without it."],
  ["avoid", "AVOID", "Fails in many major clients. Use the conventional alternative."],
  ["unknown", "UNKNOWN", "No test data for the targeted clients."],
];
export const TIER_RANK = Object.fromEntries(TIERS.map((t, i) => [t[0], i]));
export const TIER_LABEL = Object.fromEntries(TIERS.map((t) => [t[0], t[1]]));
export const TIER_DESC = Object.fromEntries(TIERS.map((t) => [t[0], t[2]]));

export function tier(feature, targets) {
  const by = supportByClient(feature, targets);
  const known = by.y.length + by.a.length + by.n.length;
  if (known === 0) return ["unknown", by];
  if (!by.n.length) return [!by.a.length ? "safe" : "partial", by];
  const majorFail = by.n.filter(([f, p]) => isMajor(f, p));
  if (!majorFail.length) return ["minor", by];
  if (majorFail.every(([f, p]) => CLASSIC_OUTLOOK.has(pk(f, p)))) return ["outlook", by];
  let majorOk = 0;
  for (const k of ["y", "a"]) for (const e of by[k]) if (isMajor(e[0], e[1])) majorOk++;
  const score = majorOk / Math.max(majorOk + majorFail.length, 1);
  return [score >= 0.6 ? "progressive" : "avoid", by];
}

// --------------------------------------------------------------------------- feature lookup

const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");

let INDEX = null;

export function nameIndex() {
  if (INDEX !== null) return INDEX;
  const idx = new Map();
  const setdefault = (k, v) => {
    if (!idx.has(k)) idx.set(k, v);
  };
  for (const [slug, f] of entries(features())) {
    const t = norm(f.title);
    setdefault(t, slug);
    setdefault(slug, slug);
    const base = t.replace(/ (property|shorthand|element|attribute|unit|image format|css property)$/, "");
    setdefault(base, slug);
    const m = /^<(\w+)>( element)?$/.exec(t);
    if (m) setdefault(m[1], slug);
    for (const part of base.split(/,\s*|\s*&\s*/)) if (/^[a-z@:\-()]+$/.test(part)) setdefault(part, slug);
  }
  const extra = {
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
  };
  for (const [k, v] of Object.entries(extra)) idx.set(k, v);
  for (const p of ["width", "height", "max-width", "max-height", "min-width", "min-height"]) idx.set(p, "css-" + p);
  for (const sem of ["article", "aside", "details", "figcaption", "figure", "footer", "header", "main",
    "mark", "nav", "section", "summary", "time"]) setdefault(sem, "html-semantics");
  INDEX = idx;
  return idx;
}

export function search(query, limit = 15) {
  const q = norm(query);
  const words = q.split(/[\s,]+/).filter(Boolean);
  const scored = [];
  for (const [slug, f] of entries(features())) {
    const title = norm(f.title);
    const hay = [slug, title, (f.keywords || []).join(" "), (f.tags || []).join(" "), (f.description || "").toLowerCase()].join(" ");
    let s = 0;
    if (q === slug || q === title) s += 100;
    if (title.includes(q) || slug.includes(q)) s += 30;
    for (const w of words) {
      if (slug.includes(w) || title.includes(w)) s += 10;
      else if (hay.includes(w)) s += 3;
    }
    if (s) scored.push([s, slug]);
  }
  return sortedBy(scored, ([s, slug]) => [-s, slug]).slice(0, limit).map(([, slug]) => slug);
}

export class FeatureLookupError extends Error {
  constructor(candidates) {
    super("no exact match");
    this.candidates = candidates;
  }
}

export function resolveFeature(name) {
  const feats = features();
  const n = norm(name);
  if (hasOwn(feats, n)) return n;
  for (const pre of ["css-", "html-", "image-", "css-at-", "css-pseudo-class-", "css-pseudo-element-", "css-unit-"]) {
    const cand = pre + strip(n, "<>@:").replace(/ /g, "-");
    if (hasOwn(feats, cand)) return cand;
  }
  const idx = nameIndex();
  for (const key of [n, strip(n, "<>"), n.replace(/;+$/, ""), n.replace(/\s*:\s*/g, ":")]) {
    if (idx.has(key)) return idx.get(key);
  }
  if (/^display\s*:\s*[\w-]+$/.test(n)) {
    const val = n.split(":")[1].trim();
    return hasOwn(feats, "css-display-" + val) ? "css-display-" + val : "css-display";
  }
  const hits = search(name, 5);
  if (hits.length === 1) return hits[0];
  throw new FeatureLookupError(hits);
}

export function getFeature(name) {
  try {
    return features()[resolveFeature(name)];
  } catch (e) {
    if (!(e instanceof FeatureLookupError)) throw e;
    let msg = `no exact match for '${name}'.`;
    if (e.candidates.length) msg += " Did you mean: " + e.candidates.map((c) => `${c} (${features()[c].title})`).join(", ");
    throw new CliError(msg);
  }
}

// --------------------------------------------------------------------------- input

export function which(cmd) {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        accessSync(p, constants.X_OK);
        return p;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

/** Read all of stdin as UTF-8. readFileSync(0) is unreliable on Windows (EOF/EAGAIN on pipes and consoles),
 * so read in chunks and treat those errors as end of input / retry. */
export function readStdin() {
  const chunks = [];
  const buf = Buffer.alloc(1 << 16);
  for (;;) {
    let n;
    try {
      n = readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e.code === "EAGAIN") {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); // non-blocking pipe: wait, retry
        continue;
      }
      if (e.code === "EOF") break;
      throw e;
    }
    if (n === 0) break;
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Return [html, meta]. Reads '-' from stdin. .mjml files are compiled with the MJML CLI. */
export function loadInput(p) {
  let src;
  let isMjml;
  // Python's text mode turns \r\n and \r into \n; do the same so offsets/sizes match.
  const universal = (t) => t.replace(/\r\n?/g, "\n");
  if (p === "-") {
    src = universal(readStdin());
    isMjml = src.trimStart().startsWith("<mjml");
  } else {
    src = universal(readFileSync(p, "utf8"));
    isMjml = p.toLowerCase().endsWith(".mjml") || src.trimStart().startsWith("<mjml");
  }
  if (!isMjml) return [src, { source: "html", mjml: null }];
  return [compileMjml(src), { source: "mjml", mjml: src }];
}

export function compileMjml(src) {
  let cmd = null;
  if (which("mjml")) cmd = ["mjml", ["-i", "-s"]];
  else if (which("npx")) cmd = ["npx", ["--yes", "mjml", "-i", "-s"]];
  if (!cmd) throw new CliError("MJML input needs the MJML CLI: npm i -g mjml (or have npx available).");
  const r = spawnSync(cmd[0], cmd[1], {
    input: src, encoding: "utf8", timeout: 180000, maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32",
  });
  if (r.error && r.error.code === "ETIMEDOUT") throw new CliError("mjml compile timed out");
  if (r.error || r.status !== 0 || !(r.stdout || "").trim()) {
    throw new CliError("mjml compile failed:\n" + ((r.stderr || r.stdout || String(r.error || ""))).slice(-2000));
  }
  return r.stdout;
}
