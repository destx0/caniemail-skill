#!/usr/bin/env node
// Node port of lint.py: same options, output and exit codes. No dependencies (Node >= 18).
import * as core from "./_core.mjs";
import { analyze, SEV_RANK } from "./_analyze.mjs";
import { isMain, parseArgs, runMain } from "./_cli.mjs";
import { CliError, count, dumps, entries, pyFixed, sortedBy } from "./_py.mjs";

export const DOC = `Lint an email (HTML or MJML) for email-client compatibility. Built as a pre-send gate.

Usage:
  lint.mjs email.html                      # human-readable report, worst first
  lint.mjs email.mjml                      # compiles with the MJML CLI first, then lints
  lint.mjs email.html --json               # machine-readable (for agents / CI)
  lint.mjs email.html --clients gmail      # only issues affecting Gmail (all platforms)
  lint.mjs email.html --fail-on warning    # exit non-zero on warnings too
  cat email.html | lint.mjs -

Options:
  --clients LIST   all (default: every client caniemail tests, incl. classic Outlook) | major |
                   aliases: gmail, outlook, outlook-windows, outlook.com, apple-mail, yahoo, aol, samsung, …
                   or family/platform (e.g. gmail/ios). Comma-separate several.
  --fail-on LEVEL  error (default) | warning | info | never
  --ignore IDS     comma list of issue ids to skip (feature slugs or rule ids).
                   You can also put <!-- caniemail-ignore: css-gap, img-missing-alt --> in the HTML.
  --min LEVEL      hide issues below this level in text output (default: info)
  --json           print JSON: {summary, issues[], safe_features[]}

Exit codes: 0 = pass, 1 = issues at/above --fail-on, 2 = usage/input error.
Severity: error = breaks in a major client (Gmail, Apple Mail, Outlook incl. classic Windows, Yahoo, Samsung)
          or makes a client drop other CSS; warning = breaks only in minor clients / decorative feature
          fails / known quirk; info = partial support worth knowing.
`;

const LEVELS = { never: 99, error: 3, warning: 2, info: 1 };

/** Checks on the MJML source itself (complements the compiled-HTML lint). */
export function mjmlSourceChecks(src) {
  const out = [];
  for (const m of src.matchAll(/<mj-style(?![^>]*inline\s*=\s*"inline")[^>]*>([\s\S]*?)<\/mj-style>/g)) {
    const body = m[1].replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    if (/[.#\w][^{}]*\{[^}]*:/.test(body)) {
      const line = count(src.slice(0, m.index), "\n") + 1;
      out.push({ type: "rule", id: "mjml-style-not-inline", slug: null, severity: "warning",
        title: "<mj-style> rules not inlined",
        message: "Non-media rules in <mj-style> without inline=\"inline\" stay in a <style> block, which " +
          "Gmail apps with non-Google accounts and several webmails drop. Use " +
          "<mj-style inline=\"inline\"> for base styles; keep media/hover in a separate <mj-style>.",
        clients: { fail: ["Gmail iOS/Android (non-Google accounts)", "some webmails"], partial: [],
          collateral: [], covered_by_fallback: [] },
        client_keys: ["gmail/android", "gmail/ios"], notes: {},
        occurrences: [{ line, snippet: "<mj-style>" }], occurrence_count: 1,
        fallback_detected: null, fix: null, source: "mjml", url: null });
    }
  }
  if (src.includes("<mj-font") && !/font-family="[^"]*(sans-serif|serif|monospace)/.test(src)) {
    out.push({ type: "rule", id: "mjml-font-fallback", slug: null, severity: "warning",
      title: "<mj-font> used without a generic fallback in font-family",
      message: "Web fonts from <mj-font> don't load in Gmail, Outlook (all) and Yahoo. Make sure every " +
        "font-family (mj-all / mj-text / mj-button) ends with a system stack, e.g. " +
        "font-family=\"Inter, Helvetica, Arial, sans-serif\".",
      clients: { fail: ["Gmail", "Outlook", "Yahoo"], partial: [], collateral: [], covered_by_fallback: [] },
      client_keys: [], notes: {}, occurrences: [], occurrence_count: 0,
      fallback_detected: null, fix: null, source: "mjml", url: null });
  }
  return out;
}

export function run(file, clients = "all", ignore = []) {
  const [html, meta] = core.loadInput(file);
  const targets = core.resolveClients(clients);
  const rep = analyze(html, targets, new Set(ignore), meta);
  if (meta.mjml) {
    rep.issues = sortedBy([...mjmlSourceChecks(meta.mjml), ...rep.issues], (i) => [-SEV_RANK[i.severity]]);
    for (const s of ["error", "warning", "info"]) rep.summary[s + "s"] = rep.issues.filter((i) => i.severity === s).length;
  }
  rep.summary.source = meta.source;
  rep.summary.clients = clients;
  rep._html = html;
  return rep;
}

export function formatText(rep, minLevel = "info", write = (s) => process.stdout.write(s + "\n")) {
  const s = rep.summary;
  const status = s.errors ? "FAIL" : s.warnings ? "PASS with warnings" : "PASS";
  write(`${status}: ${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} info  |  ` +
    `${pyFixed(s.size_bytes / 1024, 1)} KB, ${s.features_detected} features detected, clients=${s.clients}` +
    (s.source === "mjml" ? ", source=MJML (compiled)" : ""));
  const floor = LEVELS[minLevel];
  for (const i of rep.issues) {
    if (SEV_RANK[i.severity] < floor) continue;
    const lines = [...new Set(i.occurrences.map((o) => o.line).filter(Boolean))].sort((a, b) => a - b);
    const where = lines.length ? ` (line ${lines.slice(0, 6).join(", ")}${lines.length > 6 ? "…" : ""})` : "";
    write(`\n${i.severity.toUpperCase().padEnd(7)} [${i.id}] ${i.title}${where}`);
    if (i.message) write(`        ${i.message}`);
    for (const o of i.occurrences.slice(0, 3)) write(`        > ${o.snippet}`);
    for (const [k, v] of entries(i.notes || {})) write(`        #${k}: ${[...v].slice(0, 220).join("")}`);
    if (i.fix) write(`        FIX: ${i.fix}`);
  }
  if (minLevel === "info" && rep.safe_features.length) {
    write(`\nOK (${rep.safe_features.length} features fully supported): ` + rep.safe_features.join(", "));
  }
}

export async function main(argv) {
  const a = parseArgs(argv, {
    prog: "lint.mjs", doc: DOC,
    positionals: [{ name: "file" }],
    options: [
      { name: "--clients", default: "all" },
      { name: "--fail-on", default: "error", choices: Object.keys(LEVELS) },
      { name: "--ignore", default: "" },
      { name: "--min", default: "info", choices: ["info", "warning", "error"] },
      { name: "--json", flag: true },
    ],
  });
  let rep;
  try {
    rep = run(a.file, a.clients, a.ignore.split(",").map((x) => x.trim()).filter(Boolean));
  } catch (e) {
    if (e instanceof CliError || (e && typeof e.code === "string" && e.syscall)) {
      process.stderr.write(`lint: ${e.message}\n`);
      return 2;
    }
    throw e;
  }
  if (a.json) {
    const out = Object.fromEntries(Object.entries(rep).filter(([k]) => !k.startsWith("_")));
    process.stdout.write(dumps(out, { indent: 1 }) + "\n");
  } else {
    formatText(rep, a.min);
  }
  const worst = Math.max(0, ...rep.issues.map((i) => SEV_RANK[i.severity]));
  return worst >= LEVELS[a.fail_on] ? 1 : 0;
}

if (isMain(import.meta.url)) runMain(main);
