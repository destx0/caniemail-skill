#!/usr/bin/env node
// Node port of diagnose.py: same options, output and exit codes. No dependencies (Node >= 18).
import * as core from "./_core.mjs";
import { isMain, parseArgs, runMain } from "./_cli.mjs";
import * as lint from "./lint.mjs";
import { cpSlice, dumps, entries, hasOwn, pyFixed, sorted, sortedBy } from "./_py.mjs";

const DOC = `Explain why an email breaks (or may break) in ONE client: only that client's issues,
with the cause and the fix, plus the client's known quirks and matching known bugs.

Usage:
  diagnose.mjs email.html --client gmail
  diagnose.mjs email.mjml --client outlook-windows --symptom "button is square and text is Times New Roman"
  diagnose.mjs email.html --client yahoo --json
  diagnose.mjs --client gmail                      # no file: client briefing (checklist + top failures)

--client accepts aliases (gmail, gmail-ios, outlook, outlook-windows, outlook.com, new-outlook,
apple-mail, iphone, yahoo, aol, samsung, proton, gmx, web.de, …) or family/platform.
`;

const STOP = new Set(("the a an and or of in on to is it my our not no with for are be this that does doesn't dont don't " +
  "isn't email emails mail client looks look shows show when why broken breaking break").split(" "));

const words = (s) => new Set(((s || "").toLowerCase().match(/[a-z0-9@:#.-]{2,}/g) || []).filter((w) => !STOP.has(w)));
const inter = (a, b) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};
const guides = () => core.load("client-guides.json");

function guideKeys(targets) {
  const fams = [...new Set(targets.map(([f]) => f))];
  const ks = fams.filter((f) => hasOwn(guides(), f));
  return ks.length ? ks : ["_regional"];
}

const BUG_LABEL = { "gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL" };

function relatedBugs(targets, issues, symptom, limit = 8) {
  const fams = new Set(targets.map(([f]) => f));
  const labels = new Set([...fams].map((f) => (hasOwn(BUG_LABEL, f) ? BUG_LABEL[f] : "Other clients")));
  const names = [...fams].map((f) => core.shortFamily(f).toLowerCase());
  const plats = [...new Set(targets.map(([, p]) => core.shortPlatform(p).toLowerCase()))];
  const terms = words(symptom);
  for (const i of issues) {
    for (const w of words(i.title)) terms.add(w);
    for (const o of i.occurrences.slice(0, 3)) for (const w of words(o.snippet)) if ([...w].length > 3) terms.add(w);
  }
  const scored = [];
  for (const b of core.emailBugs()) {
    const title = b.title.toLowerCase();
    if (!((b.labels || []).some((l) => labels.has(l)) || names.some((n) => title.includes(n)))) continue;
    const hay = new Set([...words(b.title), ...words(cpSlice(b.body || "", 0, 600))]);
    let score = inter(terms, hay) * 2 + inter(terms, words(b.title)) * 3;
    if (plats.some((p) => title.includes(p))) score += 1;
    if (b.state === "open") score += 1;
    if (score > 1) scored.push([score, b]);
  }
  return sortedBy(scored, ([s]) => [-s]).slice(0, limit).map(([, b]) => b);
}

function checklist(targets, issues, symptom) {
  const detected = new Set(issues.map((i) => i.id));
  if (issues.some((i) => (i.clients.collateral || []).length)) detected.add("collateral");
  const terms = words(symptom);
  const items = [];
  for (const key of guideKeys(targets)) {
    for (const it of guides()[key].checklist) {
      let score = 0;
      if (it.detect !== undefined && detected.has(it.detect)) score += 10;
      if (terms.size) score += 2 * inter(terms, words(it.symptom + " " + it.cause));
      items.push([score, key, it]);
    }
  }
  return sortedBy(items, ([s]) => [-s]);
}

/** Top features that fail in this client (no file given). */
function briefing(targets) {
  const out = [];
  for (const f of Object.values(core.features())) {
    const by = core.supportByClient(f, targets);
    if (by.n.length) out.push([by.n.length, f]);
  }
  return sortedBy(out, ([n, f]) => [-n, f.title]).map(([, f]) => f);
}

const out = (s = "") => process.stdout.write(s + "\n");

export async function main(argv) {
  const a = parseArgs(argv, {
    prog: "diagnose.mjs", doc: DOC,
    positionals: [{ name: "file", nargs: "?" }],
    options: [{ name: "--client", required: true }, { name: "--symptom", default: "" }, { name: "--json", flag: true }],
  });
  const targets = core.resolveClients(a.client);
  const targetNames = sorted(new Set(targets.map(([f, p]) => core.label(f, p))));
  const g = guides();

  let issues = [];
  let rep = null;
  if (a.file) {
    rep = lint.run(a.file, a.client);
    issues = rep.issues;
  }
  const checks = checklist(targets, issues, a.symptom);
  const bugs = relatedBugs(targets, issues, a.symptom);

  if (a.json) {
    const res = {
      client: a.client, targets: targetNames,
      engine: Object.fromEntries(guideKeys(targets).map((k) => [k, g[k].engine])),
      summary: rep ? rep.summary : null,
      breaks: issues.filter((i) => i.severity === "error" || i.severity === "warning"),
      differs: issues.filter((i) => i.severity === "info"),
      checklist: checks.map(([score, key, it]) => ({ ...it, detected: score >= 10, guide: key })),
      known_bugs: bugs.map((b) => ({ number: b.number, title: b.title, state: b.state, url: b.url, labels: b.labels })),
    };
    if (!a.file) res.most_unsupported = briefing(targets).slice(0, 40).map((f) => ({ slug: f.slug, title: f.title }));
    out(dumps(res, { indent: 1 }));
    return !rep || !rep.summary.errors ? 0 : 1;
  }

  out(`# Diagnosis for ${a.client}: ${targetNames.join(", ")}`);
  for (const k of guideKeys(targets)) out(`\nEngine: ${g[k].engine}`);
  if (rep) {
    const s = rep.summary;
    out(`\n${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} info for this client ` +
      `(${pyFixed(s.size_bytes / 1024, 1)} KB).`);
    const br = issues.filter((i) => i.severity === "error" || i.severity === "warning");
    if (br.length) {
      out("\n## Will break / degrade here (fix these first)");
      for (const i of br) {
        const lines = [...new Set(i.occurrences.map((o) => o.line).filter(Boolean))].sort((x, y) => x - y);
        out(`\n- [${i.severity.toUpperCase()}] ${i.title} (${i.id})` + (lines.length ? ` lines ${lines.slice(0, 6).join(", ")}` : ""));
        out(`  Why: ${i.message}`);
        for (const [k, v] of entries(i.notes || {})) out(`  Note #${k}: ${cpSlice(v, 0, 240)}`);
        for (const o of i.occurrences.slice(0, 2)) out(`  > ${o.snippet}`);
        if (i.fix) out(`  Fix: ${i.fix}`);
      }
    }
    const diff = issues.filter((i) => i.severity === "info");
    if (diff.length) {
      out("\n## Renders differently / partial support (check if it matters)");
      for (const i of diff) {
        out(`- ${i.title} (${i.id}): ${cpSlice(i.message, 0, 300)}`);
        for (const [k, v] of entries(i.notes || {}).slice(0, 3)) out(`    #${k}: ${cpSlice(v, 0, 200)}`);
      }
    }
    if (!br.length && !diff.length) out("\nNo client-specific problems detected in the markup. See the checklist for runtime causes.");
  } else {
    const top = briefing(targets);
    out(`\n## ${top.length} caniemail features are unsupported in at least one targeted platform. Most common:`);
    out("  " + top.slice(0, 45).map((f) => f.title).join(", "));
  }
  out("\n## Client checklist (symptom -> cause -> fix)" + (a.symptom ? " — ranked for your symptom" : ""));
  for (const [score, , it] of checks.slice(0, 14)) {
    const flag = score >= 10 ? "DETECTED " : "";
    out(`- ${flag}${it.symptom}\n    cause: ${it.cause}\n    fix:   ${it.fix}`);
  }
  if (bugs.length) {
    out("\n## Possibly related known client bugs (github.com/hteumeuleu/email-bugs)");
    for (const b of bugs) out(`- #${b.number} [${b.state}] ${b.title}  ${b.url}`);
  }
  out("\nMore: references/clients/<client>.md, references/fixes.md");
  return rep && rep.summary.errors ? 1 : 0;
}

if (isMain(import.meta.url)) runMain(main);
