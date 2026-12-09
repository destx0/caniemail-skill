#!/usr/bin/env node
// Node port of build_data.py: rebuilds the same files byte for byte. No dependencies (Node >= 18;
// uses the built-in fetch for the GitHub API).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import * as core from "./_core.mjs";
import { isMain, runMain } from "./_cli.mjs";
import { CliError, cmp, cpSlice, dumps, entries, keys, ordered, parseJSON, sorted, sortedBy } from "./_py.mjs";

const DOC = `Rebuild the skill's data + generated references from upstream sources.

Usage:
    git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src
    node scripts/build_data.mjs /tmp/caniemail-src            # also fetches hteumeuleu/email-bugs
    node scripts/build_data.mjs /tmp/caniemail-src --no-bugs  # offline: keep bundled email-bugs.json

Writes (generated, don't hand-edit):
    data/features.json            every _features/*.md: all front-matter fields + body
    data/clients.json             client families, platforms, display names
    data/email-bugs.json          github.com/hteumeuleu/email-bugs issues (title, labels, state, body excerpt)
    data/caniemail-tests/*.html   caniemail's own test emails (what each feature was tested with)
    data/SOURCE.json              upstream commit + build date
    references/support-tiers.md   every feature grouped by verdict (all clients)
    references/clients/*.md       per-client guides (engine, checklist, unsupported features, bugs)
    references/caniemail-news.md  index of caniemail.com news posts (data change log)

Hand-maintained (never overwritten): data/fixes.json, data/client-guides.json, references/fixes.md, references/mjml.md

No dependencies. The repo's front matter is YAML in "flow" style with tabs, bare keys and trailing
commas, so it is normalised into JSON rather than parsed with a YAML library.
`;

const SKILL = core.SKILL;

// Python text-mode reads: universal newlines.
const readText = (p) => readFileSync(p, "utf8").replace(/\r\n?/g, "\n");
// str.splitlines()
const splitlines = (s) => {
  const parts = s.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts;
};
const listdir = (p) => sorted(readdirSync(p));

// --------------------------------------------------------------------------- front matter

function splitFrontMatter(text) {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error("no front matter");
  return [m[1], m[2].trim()];
}

export function flowToJson(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      out.push(src.slice(i, j + 1));
      i = j + 1;
    } else if (c === "'") {
      let j = i + 1;
      const buf = [];
      while (j < n) {
        if (src[j] === "'" && j + 1 < n && src[j + 1] === "'") {
          buf.push("'");
          j += 2;
          continue;
        }
        if (src[j] === "'") break;
        buf.push(src[j]);
        j += 1;
      }
      out.push(JSON.stringify(buf.join("")));
      i = j + 1;
    } else if (/[A-Za-z0-9_.-]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_. #-]/.test(src[j]) && !":,}]".includes(src[j])) j += 1;
      out.push(JSON.stringify(src.slice(i, j).trim()));
      i = j;
    } else {
      out.push(c);
      i += 1;
    }
  }
  const js = out.join("").replace(/,(\s*[}\]])/g, "$1");
  return parseJSON(js); // keeps key order (JSON.parse would move "10" before "7.0")
}

function scalar(v) {
  v = v.trim();
  if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === '"' || v[0] === "'")) {
    return v[0] === '"' ? JSON.parse(v) : v.slice(1, -1).split("''").join("'");
  }
  return v;
}

export function parseFrontMatter(fm) {
  const data = {};
  let key = null;
  let buf = [];
  const flush = () => {
    if (key === null) return;
    const raw = buf.join("\n").trim();
    data[key] = raw.startsWith("{") || raw.startsWith("[") ? flowToJson(raw) : scalar(raw);
  };
  let depth = 0;
  for (const line of splitlines(fm)) {
    const m = /^(["']?)([A-Za-z_][\w-]*)\1:[ \t]*(.*)$/.exec(line);
    if (m && depth === 0) {
      flush();
      key = m[2];
      buf = [m[3]];
    } else {
      buf.push(line);
    }
    for (const ch of line.replace(/"(\\.|[^"\\])*"/g, "")) {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
    }
  }
  flush();
  return data;
}

function loadDir(p) {
  const items = {};
  for (const name of listdir(p)) {
    if (!name.endsWith(".md") || name.startsWith("_")) continue;
    const [fm, body] = splitFrontMatter(readText(path.join(p, name)));
    let d;
    try {
      d = parseFrontMatter(fm);
    } catch (e) {
      throw new CliError(`failed to parse ${name}: ${e.message}`);
    }
    d._body = body;
    items[name.slice(0, -3)] = d;
  }
  return items;
}

function loadNicenames(p) {
  const out = {};
  let section = null;
  for (const line of readText(p).split(/(?<=\n)/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!line.startsWith(" ")) {
      section = line.split(":")[0].trim();
      out[section] = {};
    } else {
      const s = line.trim();
      const k = s.indexOf(":");
      if (k === -1) throw new CliError(`bad line in ${p}: ${s}`);
      out[section][s.slice(0, k).trim()] = scalar(s.slice(k + 1));
    }
  }
  return out;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function deepSort(v) {
  if (isObj(v)) return ordered(sorted(keys(v)).map((k) => [k, deepSort(v[k])]));
  if (Array.isArray(v)) return v.map(deepSort);
  return v;
}

/**
 * Sort every key for stable diffs, EXCEPT the version keys in stats[family][platform]: those keep
 * upstream order (oldest -> newest), because the last one is the latest tested version. Sorting them
 * as strings would put "5.1" after "12.2".
 */
export function sortedFeatures(features) {
  return ordered(sorted(keys(features)).map((slug) => {
    const f = features[slug];
    return [slug, ordered(sorted(keys(f)).map((k) => {
      const v = f[k];
      if (k !== "stats" || !isObj(v)) return [k, deepSort(v)];
      return [k, ordered(sorted(keys(v)).map((fam) => {
        const plats = v[fam];
        if (!isObj(plats)) return [fam, plats];
        return [fam, ordered(sorted(keys(plats)).map((p) => [p, isObj(plats[p]) ? ordered(entries(plats[p])) : plats[p]]))];
      }))];
    }))];
  }));
}

function asList(v) {
  if (v === null || v === undefined || v === "") return [];
  if (Array.isArray(v)) return v;
  return String(v).split(",").map((x) => x.trim()).filter(Boolean);
}

const pyInt = (v) => {
  const s = String(v).trim();
  if (!/^[+-]?\d+$/.test(s)) throw new CliError(`invalid literal for int(): '${v}'`);
  return parseInt(s, 10);
};

// --------------------------------------------------------------------------- email-bugs

async function fetchEmailBugs() {
  const issues = [];
  let page = 1;
  let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  if (!token && core.which("gh")) {
    try {
      token = execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      token = null;
    }
  }
  for (;;) {
    const url = `https://api.github.com/repos/hteumeuleu/email-bugs/issues?state=all&per_page=100&page=${page}`;
    const headers = { "Accept": "application/vnd.github+json", "User-Agent": "caniemail-skill" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`HTTP Error ${r.status}: ${r.statusText}`);
    const batch = await r.json();
    if (!batch.length) break;
    issues.push(...batch);
    page += 1;
    if (page > 20) break;
  }
  const out = [];
  for (const i of issues) {
    if ("pull_request" in i) continue;
    out.push({ number: i.number, title: i.title, state: i.state, labels: (i.labels || []).map((l) => l.name),
      url: i.html_url, created: i.created_at.slice(0, 10), updated: i.updated_at.slice(0, 10),
      comments: i.comments ?? 0, body: cpSlice(i.body || "", 0, 1500) });
  }
  return sortedBy(out, (b) => [-b.number]);
}

// --------------------------------------------------------------------------- client references

const GUIDE_FAMILIES = { "gmail": ["gmail"], "outlook": ["outlook"], "apple-mail": ["apple-mail"], "yahoo": ["yahoo"],
  "aol": ["aol"], "samsung-email": ["samsung-email"], "protonmail": ["protonmail"], "thunderbird": ["thunderbird"] };
const BUG_LABEL = { "gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL" };

function renderClientMd(key, fams, guides, bugs) {
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const g = guides[key] || guides._regional;
  const feats = core.features();
  const pairs = core.allClientPairs().filter(([f]) => fams.includes(f));
  const out = [`# ${has(guides, key) ? g.name : fams.map((f) => core.familyName(f)).join(", ")}`, "",
    "Generated by `scripts/build_data.py` from caniemail data + `data/client-guides.json` + email-bugs. " +
    "For a specific email run `scripts/diagnose.py email.html --client " + (key !== "_regional" ? key : fams[0]) + "`.", "",
    "## Rendering engine", "", g.engine, "",
    "## Symptom → cause → fix", "", "| Symptom | Cause | Fix | Auto-detected by |", "|---|---|---|---|"];
  for (const it of g.checklist) out.push(`| ${it.symptom} | ${it.cause} | ${it.fix} | ${it.detect ? "`" + it.detect + "`" : "-"} |`);
  out.push("", "## Features not (fully) supported — latest tested versions", "",
    "Codes: **no** = not supported, **partial** = see note. Platforms: " + pairs.map(([f, p]) => core.label(f, p)).join(", ") + ".", "");
  out.push("| Feature | Slug | " + pairs.map(([f, p]) => core.label(f, p)).join(" | ") + " | Notes |", "|" + "---|".repeat(pairs.length + 3));
  const collRows = [];
  for (const [slug, f] of sortedBy(entries(feats), ([, x]) => [x.category, x.title.toLowerCase()])) {
    const cells = [];
    const notesUsed = new Set();
    let bad = false;
    for (const [fam, p] of pairs) {
      const lt = core.latest(f, fam, p);
      if (!lt) {
        cells.push("–");
        continue;
      }
      const [, code, ns] = lt;
      if (code === "n" || code === "a") bad = true;
      for (const x of ns) notesUsed.add(x);
      cells.push({ y: "yes", n: "**no**", a: "partial", u: "?" }[code] + ns.map((x) => ` #${x}`).join(""));
    }
    if (!bad) continue;
    const nb = f.notes_by_num || {};
    const noteKey = (x) => (/^\d+$/.test(x) ? parseInt(x, 10) : 0);
    const notesTxt = sortedBy([...notesUsed], (x) => [noteKey(x)]).map((x) => `#${x}: ${has(nb, x) ? nb[x] : ""}`).join("<br>");
    const title = f.title.replace(/\|/g, "\\|");
    out.push(`| ${title} | \`${slug}\` | ` + cells.join(" | ") + ` | ${notesTxt.replace(/\|/g, "/")} |`);
    const coll = [...core.destructiveNotes(f)].filter((x) => notesUsed.has(x));
    if (coll.length) collRows.push([f, coll]);
  }
  if (collRows.length) {
    out.push("", "## Collateral damage (client drops more than the feature itself)", "");
    for (const [f, nums] of collRows) for (const x of sorted(nums)) out.push(`- **${f.title}** (\`${f.slug}\`) #${x}: ${f.notes_by_num[x]}`);
  }
  const labels = new Set(fams.map((f) => (has(BUG_LABEL, f) ? BUG_LABEL[f] : "Other clients")));
  const names = fams.map((f) => core.shortFamily(f).toLowerCase());
  const onlyOther = labels.size === 1 && labels.has("Other clients");
  const rel = bugs.filter((b) => b.labels.some((l) => labels.has(l)) && (!onlyOther || names.some((x) => b.title.toLowerCase().includes(x))));
  if (rel.length) {
    out.push("", `## Known bugs from hteumeuleu/email-bugs (${rel.length})`, "");
    for (const b of rel) out.push(`- [#${b.number}](${b.url}) [${b.state}] ${b.title}`);
  }
  return out.join("\n") + "\n";
}

// --------------------------------------------------------------------------- main

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function main(argv) {
  const args = argv.filter((a) => !a.startsWith("--"));
  if (args.length !== 1) throw new CliError(DOC);
  const src = args[0];
  const noBugs = argv.includes("--no-bugs");
  const raw = loadDir(path.join(src, "_features"));
  const clientsRaw = loadDir(path.join(src, "_clients"));
  const nice = loadNicenames(path.join(src, "_data", "nicenames.yml"));
  const niceFam = nice.family || {};
  const famName = (slug) => (Object.prototype.hasOwnProperty.call(niceFam, slug) ? niceFam[slug] : slug);
  const or = (v, d) => (v === undefined || v === null || v === "" || v === false ||
    (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length) || (Array.isArray(v) && !v.length) ? d : v);
  const getd = (o, k, d) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : d);

  const features = {};
  for (const [slug, d] of Object.entries(raw)) {
    const rec = {};
    for (const [k, v] of Object.entries(d)) if (!k.startsWith("_")) rec[k] = v;
    Object.assign(rec, {
      slug, title: getd(d, "title", slug), description: or(d.description, ""),
      category: (or(d.category, "")).trim(), keywords: asList(d.keywords),
      tags: asList(d.tags), last_test_date: getd(d, "last_test_date", ""),
      test_url: getd(d, "test_url", ""), test_results_url: or(d.test_results_url, or(d.test_url_result, "")),
      url: `https://www.caniemail.com/features/${slug}/`, notes: or(d.notes, ""),
      notes_by_num: or(d.notes_by_num, {}), links: or(d.links, {}),
      stats: or(d.stats, {}), body: getd(d, "_body", ""),
    });
    features[slug] = rec;
  }

  const clients = { families: {}, nicenames: nice };
  for (const [slug, d] of Object.entries(clientsRaw)) {
    clients.families[slug] = { name: famName(slug), platforms: asList(d.platforms), display_order: pyInt(or(getd(d, "display_order", 99), 99)) };
  }
  for (const feat of Object.values(features)) {
    for (const [fam, plats] of Object.entries(feat.stats)) {
      if (!Object.prototype.hasOwnProperty.call(clients.families, fam)) clients.families[fam] = { name: famName(fam), platforms: [], display_order: 99 };
      const entry = clients.families[fam];
      for (const p of Object.keys(plats)) if (!entry.platforms.includes(p)) entry.platforms.push(p);
    }
  }

  const data = path.join(SKILL, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, "features.json"), dumps(sortedFeatures(features), { indent: 0 }), "utf8");
  writeFileSync(path.join(data, "clients.json"), dumps(clients, { indent: 1, sortKeys: true }), "utf8");

  const testsSrc = path.join(src, "tests");
  const testsDst = path.join(data, "caniemail-tests");
  if (existsSync(testsSrc) && statSync(testsSrc).isDirectory()) {
    rmSync(testsDst, { recursive: true, force: true });
    mkdirSync(testsDst);
    for (const name of readdirSync(testsSrc)) {
      if (!name.endsWith(".html")) continue;
      const from = path.join(testsSrc, name);
      const to = path.join(testsDst, name);
      copyFileSync(from, to);
      const st = statSync(from);
      chmodSync(to, st.mode & 0o7777);
      utimesSync(to, st.atime, st.mtime);
    }
  }

  const bugsPath = path.join(data, "email-bugs.json");
  if (!noBugs) {
    try {
      const bugs = await fetchEmailBugs();
      writeFileSync(bugsPath, dumps(bugs, { indent: 0 }), "utf8");
    } catch (e) {
      process.stderr.write(`warning: could not fetch email-bugs (${e.message}); keeping existing file\n`);
    }
  }

  let commit = "";
  const g = spawnSync("git", ["-C", src, "log", "-1", "--format=%H %cs"], { encoding: "utf8" });
  if (!g.error) commit = (g.stdout || "").trim();
  writeFileSync(path.join(data, "SOURCE.json"), dumps({ caniemail_repo: "https://github.com/hteumeuleu/caniemail", caniemail_commit: commit,
    email_bugs_repo: "https://github.com/hteumeuleu/email-bugs", built: today(), features: Object.keys(features).length },
  { indent: 1, ensureAscii: true }));

  // ---- generated references
  core.clearCache();
  const { renderTiersMarkdown } = await import("./caniemail.mjs");
  const refs = path.join(SKILL, "references");
  mkdirSync(path.join(refs, "clients"), { recursive: true });
  writeFileSync(path.join(refs, "support-tiers.md"), renderTiersMarkdown(), "utf8");
  const guides = core.load("client-guides.json");
  const bugs = core.emailBugs();
  const covered = new Set();
  for (const [key, fams] of Object.entries(GUIDE_FAMILIES)) {
    for (const f of fams) covered.add(f);
    writeFileSync(path.join(refs, "clients", `${key}.md`), renderClientMd(key, fams, guides, bugs), "utf8");
  }
  const regional = sorted(new Set(core.allClientPairs().map(([f]) => f).filter((f) => !covered.has(f))));
  writeFileSync(path.join(refs, "clients", "regional-and-others.md"), renderClientMd("_regional", regional, guides, bugs), "utf8");

  const posts = path.join(src, "_posts");
  if (existsSync(posts) && statSync(posts).isDirectory()) {
    const lines = ["# caniemail.com news (generated index)", "",
      "Change log of the caniemail data: new features, clients and notable support changes.", ""];
    for (const name of [...listdir(posts)].sort((a, b) => cmp(b, a))) {
      if (!name.endsWith(".md")) continue;
      const txt = readText(path.join(posts, name));
      const t = /^title:\s*"?(.*?)"?\s*$/m.exec(txt);
      const m = /^(\d{4})-(\d{2})-(\d{2})-(.*)\.md$/.exec(name);
      if (m) {
        const url = `https://www.caniemail.com/news/${m[1]}-${m[2]}-${m[3]}-${m[4]}/`;
        lines.push(`- ${m[1]}-${m[2]}-${m[3]} [${t ? t[1] : m[4]}](${url})`);
      }
    }
    writeFileSync(path.join(refs, "caniemail-news.md"), lines.join("\n") + "\n", "utf8");
  }
  process.stdout.write(`wrote ${Object.keys(features).length} features, ${Object.keys(clients.families).length} client families, ` +
    `${bugs.length} email-bugs, client guides for ${Object.keys(GUIDE_FAMILIES).length + 1} groups\n`);
  return 0;
}

if (isMain(import.meta.url)) runMain(main);
