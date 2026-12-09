#!/usr/bin/env node
// Node port of caniemail.py: same commands, options and output. No dependencies (Node >= 18).
import { existsSync } from "node:fs";
import path from "node:path";
import * as core from "./_core.mjs";
import { isMain, parseArgs, runMain, UsageError } from "./_cli.mjs";
import {
  cpSlice, dumps, entries, floatRepr, hasOwn, keys, ljust, ordered, sorted, sortedBy, values,
} from "./_py.mjs";

const DOC = `Look up caniemail.com support data (no dependencies).

Commands
  verdict <feature...> [--notes]   one-line verdict per feature (worst first)
  show <feature> [--history]       full per-client table, notes, links, test files
  search <words...>                find features by name / keyword / tag
  tiers [--category C] [--tier T]  every feature grouped by verdict
  client <client> [--status n,a] [--category C]   what a client fails / half-supports
  bugs [words...] [--client C] [--open]           search known client bugs (hteumeuleu/email-bugs)
  test <feature>                   path of caniemail's own HTML test email for that feature
  clients                          client families, platforms and aliases

Global option (anywhere): --clients LIST   all (default) | major | aliases (gmail, outlook-windows,
  outlook.com, apple-mail, yahoo, samsung …) | family/platform. Comma-separate several.
  --json  machine-readable output for verdict/show/search/client/bugs.

A <feature> can be a slug (css-display-flex), title (display:flex), property (gap), tag (<video>),
at-rule (@media) or pseudo-class (:hover).
`;

const out = (s = "") => process.stdout.write(s + "\n");
const pct = (x) => floatRepr(x);

function fixOf(slug) {
  if (!hasOwn(core.fixes(), slug)) return null;
  const fx = core.fixes()[slug];
  return fx && typeof fx === "object" && !Array.isArray(fx) ? (fx.fix ?? null) : fx;
}

export function verdictRecord(f, targets) {
  const [t, by] = core.tier(f, targets);
  const major = (es) => es.filter((e) => core.isMajor(e[0], e[1]));
  const minor = (es) => es.filter((e) => !core.isMajor(e[0], e[1]));
  return {
    slug: f.slug, title: f.title, tier: t, verdict: core.TIER_LABEL[t],
    meaning: core.TIER_DESC[t], estimated_support: core.estimatedSupport(f),
    fails_major: core.compress(major(by.n), targets), fails_minor: core.compress(minor(by.n), targets),
    partial_major: core.compress(major(by.a), targets), partial_minor: core.compress(minor(by.a), targets),
    collateral_notes: sorted(core.destructiveNotes(f)),
    notes: f.notes_by_num || {}, fix: fixOf(f.slug), url: f.url,
    last_test_date: f.last_test_date ?? null,
  };
}

function printVerdict(r, notes = false) {
  const est = r.estimated_support;
  const bits = [];
  if (r.fails_major) bits.push("NO (major): " + r.fails_major);
  if (r.fails_minor) bits.push("no (minor): " + r.fails_minor);
  if (r.partial_major) bits.push("partial (major): " + r.partial_major);
  out(`[${r.verdict}] ${r.title} (${r.slug}) - est. ${pct(est.y)}% yes/${pct(est.a)}% partial - ` +
    (bits.length ? bits.join("; ") : "supported in all targeted clients"));
  if (r.collateral_notes.length) {
    out(`    ! collateral damage notes: ${r.collateral_notes.map((n) => "#" + n).join(", ")} (client drops more than this feature)`);
  }
  if (notes) for (const [k, v] of entries(r.notes)) out(`    #${k}: ${v}`);
  if (r.fix && r.tier !== "safe") out(`    fix: ${r.fix}`);
}

function cmdVerdict(a) {
  const recs = sortedBy(a.features.map((n) => verdictRecord(core.getFeature(n), a.targets)), (r) => [-core.TIER_RANK[r.tier]]);
  if (a.json) return out(dumps(recs, { indent: 1 }));
  for (const r of recs) printVerdict(r, a.notes);
}

const localTest = (f) => path.join(core.DATA, "caniemail-tests", path.posix.basename(f.test_url));

function cmdShow(a) {
  const f = core.getFeature(a.feature.join(" "));
  const r = verdictRecord(f, a.targets);
  if (a.json) {
    r.stats = f.stats;
    for (const k of ["description", "category", "keywords", "tags", "links", "test_url", "test_results_url", "notes", "body", "code_sample"]) {
      r[k] = f[k] ?? null;
    }
    return out(dumps(r, { indent: 1 }));
  }
  const est = r.estimated_support;
  out(`# ${f.title}  (${f.slug}, ${f.category})`);
  if (f.description) out(f.description);
  out(`URL: ${f.url}   last tested: ${f.last_test_date || "?"}`);
  if (f.test_results_url) out(`Render screenshots: ${f.test_results_url}`);
  if (f.test_url) out(`Test email: ${existsSync(localTest(f)) ? localTest(f) : "https://www.caniemail.com" + f.test_url}`);
  out(`caniemail estimated support: ${pct(est.y)}% yes, ${pct(est.a)}% partial, ${pct(est.n)}% no, ${pct(est.u)}% unknown`);
  out(`VERDICT (${a.targets.length} targeted client/platforms): ${r.verdict} - ${r.meaning}`);
  if (r.fix) out(`Fix / alternative: ${r.fix}`);
  out("\n## Support by client (latest tested version)");
  const fams = core.clients().families || {};
  const order = (fam) => (hasOwn(fams, fam) && fams[fam].display_order !== undefined ? fams[fam].display_order : 99);
  for (const [fam, plats] of sortedBy(entries(f.stats), ([fam]) => [order(fam), fam])) {
    for (const [plat, versions] of entries(plats)) {
      const [ver, code, notes] = core.latest(f, fam, plat);
      const noteS = notes.map((n) => ` #${n}`).join("");
      const major = core.isMajor(fam, plat) ? "*" : " ";
      let line = ` ${major}${ljust(core.label(fam, plat), 34)} ${ljust(core.CODE_WORD[code] ?? code, 8)}${ljust(noteS, 8)} (v${ver})`;
      const codes = values(versions).map((v) => core.parseValue(v)[0]);
      if (a.history && keys(versions).length > 1) {
        line += "   history: " + entries(versions).map(([v, c]) => `${v}:${c}`).join(", ");
      } else if (new Set(codes).size > 1) {
        const [fv, fc] = entries(versions)[0];
        line += `   (was ${core.CODE_WORD[core.parseValue(fc)[0]] ?? "None"} in v${fv})`;
      }
      out(line);
    }
  }
  out("  (* = major client)");
  if (f.notes) out(`\nGeneral note: ${f.notes}`);
  if (f.notes_by_num && keys(f.notes_by_num).length) {
    out("\n## Notes");
    const coll = core.destructiveNotes(f);
    for (const [k, v] of entries(f.notes_by_num)) {
      out(`  #${k}: ${v}` + (coll.has(k) ? "   <- COLLATERAL: client drops more than this feature" : ""));
    }
  }
  if (f.body) out("\n## Details\n" + f.body);
  if (f.links && keys(f.links).length) {
    out("\n## Links");
    for (const [k, v] of entries(f.links)) out(`  - ${k}: ${v}`);
  }
}

function cmdSearch(a) {
  const hits = core.search(a.words.join(" "), a.limit);
  if (a.json) return out(dumps(hits.map((s) => verdictRecord(core.features()[s], a.targets)), { indent: 1 }));
  if (!hits.length) out("no matches");
  for (const slug of hits) {
    const f = core.features()[slug];
    const [t] = core.tier(f, a.targets);
    out(`${ljust(slug, 42)} ${ljust(cpSlice(f.title, 0, 50), 50)} [${core.TIER_LABEL[t]}]`);
  }
}

function tierGroups(targets, category = null) {
  const groups = Object.fromEntries(core.TIERS.map((t) => [t[0], []]));
  for (const [, f] of sortedBy(entries(core.features()), ([slug]) => [slug])) {
    if (category && f.category !== category) continue;
    const [t, by] = core.tier(f, targets);
    groups[t].push([f, by]);
  }
  return groups;
}

function cmdTiers(a) {
  const groups = tierGroups(a.targets, a.category);
  for (const [key, name, desc] of core.TIERS) {
    if (a.tier && key !== a.tier) continue;
    const items = groups[key];
    if (!items.length) continue;
    out(`\n== ${name} (${items.length}) - ${desc}`);
    for (const [f, by] of items) {
      const maj = by.n.filter((e) => core.isMajor(e[0], e[1]));
      const detail = maj.length ? "no: " + core.compress(maj, a.targets) : "";
      out(`  ${ljust(cpSlice(f.title, 0, 45), 45)} ${ljust(f.slug, 40)} ${cpSlice(detail, 0, 120)}`);
    }
  }
}

export function renderTiersMarkdown(targets = null) {
  targets = targets && targets.length ? targets : core.resolveClients("all");
  const lines = ["# caniemail support tiers (generated)", "",
    "Generated by `scripts/build_data.py`. Verdicts consider **every client caniemail tests** " +
    "(maximum-compatibility target). Major clients: " +
    core.MAJOR_CLIENTS.map(([f, p]) => core.label(f, p)).join(", ") + ".",
    "Each client's latest tested version is used. `#n` = that feature's note " +
    "(`caniemail.py show <slug>`). Regenerate rather than hand-edit.", "",
    "Contents: " + core.TIERS.map(([, n]) => `[${n}](#${n.toLowerCase().replace(/ /g, "-").replace(/,/g, "")})`).join(" · "), ""];
  const groups = tierGroups(targets);
  for (const [key, name, desc] of core.TIERS) {
    const items = groups[key];
    if (!items.length) continue;
    lines.push(`## ${name}`, "", `${desc} (${items.length} features)`, "",
      "| Feature | Slug | Est. yes% | Fails in major clients | Fails in minor clients |", "|---|---|---|---|---|");
    for (const [f, by] of sortedBy(items, ([x]) => [x.category, x.title.toLowerCase()])) {
      const est = core.estimatedSupport(f);
      const maj = by.n.filter((e) => core.isMajor(e[0], e[1]));
      const mnr = by.n.filter((e) => !core.isMajor(e[0], e[1]));
      const title = f.title.replace(/\|/g, "\\|");
      lines.push(`| ${title} | \`${f.slug}\` | ${pct(est.y)} | ${core.compress(maj, targets) || "-"} | ` +
        `${core.compress(mnr, targets) || "-"} |`);
    }
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

function cmdClient(a) {
  const targets = core.resolveClients(a.client);
  const status = new Set(a.status ? a.status.split(",") : ["n", "a"]);
  const rows = [];
  const feats = sortedBy(entries(core.features()), ([slug, f]) => [f.category, slug]);
  for (const [fam, p] of targets) {
    for (const [slug, f] of feats) {
      if (a.category && f.category !== a.category) continue;
      const lt = core.latest(f, fam, p);
      if (lt && status.has(lt[1])) {
        rows.push({ client: core.label(fam, p), status: core.CODE_WORD[lt[1]], slug, title: f.title, category: f.category,
          notes: ordered(lt[2].map((n) => [n, hasOwn(f.notes_by_num, n) ? f.notes_by_num[n] : ""])) });
      }
    }
  }
  if (a.json) return out(dumps(rows, { indent: 1 }));
  let cur = null;
  for (const r of rows) {
    if (r.client !== cur) {
      cur = r.client;
      out(`\n== ${cur}`);
    }
    const notes = entries(r.notes).map(([k, v]) => `#${k} ${v}`).join("; ");
    out(`  ${ljust(r.status, 8)} ${ljust(cpSlice(r.title, 0, 45), 45)} ${ljust(r.slug, 38)} ${cpSlice(notes, 0, 160)}`);
  }
}

function cmdBugs(a) {
  const bugs = core.emailBugs();
  const terms = a.words.map((w) => w.toLowerCase());
  let famLabel = null;
  let names = [];
  if (a.client) {
    const fams = new Set(core.resolveClients(a.client).map(([f]) => f));
    const lab = { "gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL" };
    famLabel = new Set([...fams].map((f) => (hasOwn(lab, f) ? lab[f] : "Other clients")));
    names = [...fams].map((f) => core.shortFamily(f).toLowerCase());
  }
  const res = [];
  for (const b of bugs) {
    if (a.open && b.state !== "open") continue;
    if (famLabel && !(b.labels.some((l) => famLabel.has(l)) || names.some((n) => b.title.toLowerCase().includes(n)))) continue;
    const hay = (b.title + " " + (b.body || "")).toLowerCase();
    if (terms.length && !terms.every((t) => hay.includes(t))) continue;
    res.push(b);
  }
  if (a.json) return out(dumps(res, { indent: 1 }));
  if (!bugs.length) out("no email-bugs data bundled (run build_data.py)");
  for (const b of res.slice(0, a.limit)) {
    out(`#${ljust(String(b.number), 4)} [${ljust(b.state, 6)}] ${ljust(cpSlice(b.labels.join(","), 0, 22), 22)} ${b.title}\n       ${b.url}`);
    if (a.body && b.body) out("       " + cpSlice(b.body, 0, 700).split("\n").join("\n       "));
  }
  out(`\n${res.length} match(es)`);
}

function cmdTest(a) {
  const f = core.getFeature(a.feature.join(" "));
  if (!f.test_url) return out("no test file recorded");
  out(existsSync(localTest(f)) ? localTest(f) : "https://www.caniemail.com" + f.test_url);
  if (f.test_results_url) out("screenshots: " + f.test_results_url);
}

function cmdClients() {
  const fams = core.clients().families || {};
  const pairs = core.allClientPairs();
  for (const [fam, d] of sortedBy(entries(fams), ([fam, d]) => [d.display_order ?? 99, fam])) {
    const plats = sorted(new Set(pairs.filter(([f]) => f === fam).map(([, p]) => p)));
    out(`${ljust(fam, 16)} ${ljust(d.name ?? fam, 22)} platforms: ${plats.join(", ")}`);
  }
  out("\nmajor: " + core.MAJOR_CLIENTS.map(([f, p]) => `${f}/${p}`).join(", "));
  out("aliases: " + sorted(Object.keys(core.ALIASES)).join(", "));
}

const CATS = ["css", "html", "image", "others"];
const COMMANDS = {
  verdict: { fn: cmdVerdict, positionals: [{ name: "features", nargs: "+" }], options: [{ name: "--notes", flag: true }] },
  show: { fn: cmdShow, positionals: [{ name: "feature", nargs: "+" }], options: [{ name: "--history", flag: true }] },
  search: { fn: cmdSearch, positionals: [{ name: "words", nargs: "+" }], options: [{ name: "--limit", type: "int", default: 15 }] },
  tiers: { fn: cmdTiers, positionals: [], options: [{ name: "--category", choices: CATS },
    { name: "--tier", choices: core.TIERS.map((t) => t[0]) }] },
  client: { fn: cmdClient, positionals: [{ name: "client" }], options: [{ name: "--status" }, { name: "--category", choices: CATS }] },
  bugs: { fn: cmdBugs, positionals: [{ name: "words", nargs: "*" }], options: [{ name: "--client" }, { name: "--open", flag: true },
    { name: "--body", flag: true }, { name: "--limit", type: "int", default: 30 }] },
  test: { fn: cmdTest, positionals: [{ name: "feature", nargs: "+" }], options: [] },
  clients: { fn: cmdClients, positionals: [], options: [] },
};

export async function main(argv) {
  argv = [...argv];
  let clients = "all";
  const ci = argv.indexOf("--clients");
  if (ci !== -1) {
    clients = argv[ci + 1];
    argv.splice(ci, 2);
  }
  const asJson = argv.includes("--json");
  argv = argv.filter((x) => x !== "--json");
  if (argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(DOC);
    return 0;
  }
  const cmd = argv[0];
  if (!cmd || !hasOwn(COMMANDS, cmd)) {
    const choices = Object.keys(COMMANDS).map((c) => `'${c}'`).join(", ");
    throw new UsageError(cmd
      ? `usage: caniemail.mjs {${Object.keys(COMMANDS).join(",")}} ...\ncaniemail.mjs: error: argument cmd: invalid choice: '${cmd}' (choose from ${choices})`
      : `usage: caniemail.mjs {${Object.keys(COMMANDS).join(",")}} ...\ncaniemail.mjs: error: the following arguments are required: cmd`);
  }
  const spec = COMMANDS[cmd];
  const a = parseArgs(argv.slice(1), { prog: `caniemail.mjs ${cmd}`, doc: DOC, positionals: spec.positionals, options: spec.options });
  a.targets = core.resolveClients(clients);
  a.json = asJson;
  spec.fn(a);
  return 0;
}

if (isMain(import.meta.url)) runMain(main);
