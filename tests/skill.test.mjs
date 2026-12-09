// Regression tests for the Node port. Run: node --test tests/   (Node >= 18, no installs)
// Mirrors tests/test_skill.py. The "parity" suite also checks Node output against the Python
// scripts when python3 is installed, and is skipped otherwise.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import * as core from "../scripts/_core.mjs";
import { analyze } from "../scripts/_analyze.mjs";
import { ALL_STEPS, Fixer, pyArith } from "../scripts/autofix.mjs";
import { pyFixed, pyRound, pyRoundN } from "../scripts/_py.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const SCRIPTS = path.join(SKILL, "scripts");
const FIX = path.join(HERE, "fixtures");

const read = (name) => readFileSync(path.join(FIX, name), "utf8");
const ids = (rep, sev = null) => new Set(rep.issues.filter((i) => sev === null || i.severity === sev).map((i) => i.id));
const lintHtml = (html, clients = "all") => analyze(html, core.resolveClients(clients));
const run = (script, ...args) => spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { encoding: "utf8" });

describe("data", () => {
  it("features loaded", () => {
    const f = core.features();
    assert.ok(Object.keys(f).length >= 300);
    for (const slug of ["css-display-flex", "html-video", "css-at-media-prefers-color-scheme"]) {
      assert.ok(slug in f);
      assert.ok(Object.keys(f[slug].stats).length);
    }
    assert.ok(Object.values(f).some((x) => x.test_results_url));
  });

  it("bugs and guides", () => {
    assert.ok(core.emailBugs().length > 50);
    assert.ok("gmail" in core.load("client-guides.json"));
  });

  it("aliases", () => {
    assert.deepEqual(new Set(core.resolveClients("gmail").map(([f]) => f)), new Set(["gmail"]));
    assert.deepEqual(core.resolveClients("outlook-windows"), [["outlook", "windows"], ["outlook", "windows-mail"]]);
    assert.ok(core.resolveClients("new-outlook").some(([f, p]) => f === "outlook" && p === "outlook-com"));
  });

  it("resolve feature", () => {
    for (const [name, slug] of [["gap", "css-gap"], ["display:flex", "css-display-flex"], ["<video>", "html-video"],
      ["@media", "css-at-media"], [":hover", "css-pseudo-class-hover"], ["dark mode", "css-at-media-prefers-color-scheme"]]) {
      assert.equal(core.resolveFeature(name), slug, name);
    }
  });

  it("latest version = upstream's newest, not the string-sorted last", () => {
    // build_data keeps upstream (chronological) version order; sorting would put "6.1" after "12.2".
    assert.equal(core.latest(core.features()["css-max-width"], "apple-mail", "ios")[0], "12.2");
    // new Outlook for Mac (16.80) supersedes the 2016 result
    assert.deepEqual(core.latest(core.features()["css-variables"], "outlook", "macos").slice(0, 2), ["16.80", "n"]);
  });
});

describe("lint", () => {
  it("good email passes", () => {
    const rep = lintHtml(read("good.html"));
    assert.equal(rep.summary.errors, 0, [...ids(rep, "error")].join(","));
  });

  it("bad email errors", () => {
    const rep = lintHtml(read("bad.html"));
    const errs = ids(rep, "error");
    for (const want of ["css-variables", "html-video", "html-svg", "relative-url", "css-position", "css-unit-rem"]) {
      assert.ok(errs.has(want), want);
    }
    assert.ok(ids(rep).has("gmail-non-google-accounts"));
  });

  it("whitespace rgb is collateral in gmail", () => {
    const rep = lintHtml('<html><head><style>.a{color:rgb(0 0 0 / 50%)}</style></head><body><p class="a">x</p></body></html>', "gmail");
    const issue = rep.issues.find((i) => i.id === "css-rgb");
    assert.equal(issue.severity, "error");
    assert.ok(issue.clients.collateral.length);
  });

  it("comma rgb not collateral", () => {
    const rep = lintHtml('<p style="color:rgb(0,0,0)">x</p>', "gmail");
    assert.ok(!rep.issues.some((i) => i.id === "css-rgb" && i.clients.collateral.length));
  });

  it("scoped note padding", () => {
    const bad = lintHtml('<table><tr><td><a href="https://x.y" style="padding:10px">x</a></td></tr></table>', "outlook-windows");
    const good = lintHtml('<table><tr><td style="padding:10px"><a href="https://x.y">x</a></td></tr></table>', "outlook-windows");
    assert.ok(ids(bad, "error").has("css-padding"));
    assert.ok(!ids(good, "error").has("css-padding"));
  });

  it("media query rules not graded for outlook", () => {
    const rep = lintHtml('<html><head><style>@media (max-width:600px){ .c { width:100% !important; } }</style></head>' +
      '<body><table><tr><td class="c">x</td></tr></table></body></html>', "outlook-windows");
    assert.ok(!ids(rep, "error").has("css-width"));
  });

  it("author fallback downgrades", () => {
    const rep = lintHtml('<table><tr><td style="background-color:#7f7f7f; background-color:rgba(0,0,0,0.5)">x</td></tr></table>', "outlook-windows");
    assert.ok(!ids(rep, "error").has("css-rgba"));
  });

  it("vml covers background image", () => {
    const html = '<html xmlns:v="urn:schemas-microsoft-com:vml"><body><table><tr><td bgcolor="#123456" style="background-image:url(\'https://x.y/a.jpg\')">' +
      '<!--[if gte mso 9]><v:rect fill="true"><v:fill type="frame" src="https://x.y/a.jpg"/></v:rect><![endif]-->x</td></tr></table></body></html>';
    assert.ok(!ids(lintHtml(html, "outlook-windows"), "error").has("css-background-image"));
  });

  it("gmail clipping", () => {
    const rep = lintHtml("<html><body>" + "<p>x</p>".repeat(15000) + "</body></html>", "gmail");
    assert.ok(ids(rep, "error").has("gmail-clipping"));
  });

  it("inline ignore", () => {
    const rep = lintHtml('<!-- caniemail-ignore: html-video --><video src="https://x.y/v.mp4"></video>');
    assert.ok(!ids(rep).has("html-video"));
  });

  it("CLI exit codes and json", () => {
    let r = run("lint.mjs", path.join(FIX, "good.html"));
    assert.equal(r.status, 0, r.stdout.slice(-500));
    r = run("lint.mjs", path.join(FIX, "bad.html"), "--json");
    assert.equal(r.status, 1);
    const data = JSON.parse(r.stdout);
    assert.ok(data.summary.errors > 0);
    assert.ok(data.issues.every((i) => "severity" in i && "id" in i));
    r = run("lint.mjs", path.join(FIX, "missing.html"));
    assert.equal(r.status, 2);
    r = run("lint.mjs", path.join(FIX, "bad.html"), "--clients", "nope");
    assert.equal(r.status, 2);
  });

  it("CRLF file lints like the LF file (Python universal-newline semantics)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "caniemail-"));
    try {
      const crlf = path.join(dir, "crlf.html");
      writeFileSync(crlf, read("bad.html").replace(/\n/g, "\r\n"));
      const a = JSON.parse(run("lint.mjs", path.join(FIX, "bad.html"), "--json").stdout);
      const b = JSON.parse(run("lint.mjs", crlf, "--json").stdout);
      assert.deepEqual(b.summary, a.summary);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("diagnose", () => {
  it("only target client", () => {
    const r = run("diagnose.mjs", path.join(FIX, "bad.html"), "--client", "gmail", "--json");
    const data = JSON.parse(r.stdout);
    for (const i of [...data.breaks, ...data.differs]) for (const k of i.client_keys) assert.ok(k.startsWith("gmail/"), `${i.id} ${k}`);
    assert.ok(data.checklist.length);
  });

  it("briefing without file", () => {
    const r = run("diagnose.mjs", "--client", "yahoo");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.toLowerCase().includes("checklist"));
  });
});

describe("autofix", () => {
  const fix = (html, steps = null) => new Fixer(html, steps || [...ALL_STEPS]).run();

  it("colors", () => {
    const out = fix('<p style="color:rgb(0 128 0); background-color:rgba(0 0 0 / 50%)">x</p>', ["colors"]);
    assert.ok(out.includes("color:#008000"));
    assert.ok(out.includes("background-color:#808080"));
    assert.ok(out.includes("rgba(0,0,0,0.5)"));
    assert.doesNotMatch(out, /rgba?\(\d+ /);
  });

  it("modern colors", () => {
    assert.ok(fix('<p style="color:oklch(62.8% 0.2577 29.23)">x</p>', ["colors"]).includes("#ff0000"));
    assert.ok(fix('<p style="color:hsl(120, 100%, 25%)">x</p>', ["colors"]).includes("#008000"));
  });

  it("units vars calc", () => {
    const html = '<html><head><style>:root{--gap:2rem}</style></head><body><div style="padding:var(--gap); width:calc(100px + 20px)">x</div></body></html>';
    const out = fix(html, ["units", "vars", "calc"]);
    assert.ok(out.includes("padding:32px"));
    assert.ok(out.includes("width:120px"));
    assert.ok(!out.includes("--gap"));
  });

  it("inline", () => {
    const html = '<html><head><style>.btn{color:#fff} td .x{font-weight:bold} a:hover{color:red}' +
      "@media (max-width:600px){.btn{color:#000}}</style></head>" +
      '<body><table><tr><td><a class="btn" href="https://x.y" style="font-size:14px">b</a><span class="x">s</span></td></tr></table></body></html>';
    const out = fix(html, ["inline"]);
    assert.match(out, /<a class="btn"[^>]*style="color:#fff; font-size:14px"/);
    assert.ok(out.includes('style="font-weight:bold"'));
    assert.ok(out.includes("a:hover"));
    assert.ok(out.includes("@media"));
    assert.ok(!out.includes(".btn{color:#fff}"));
  });

  it("head and images", () => {
    const out = fix('<html><head><title>t</title></head><body><img src="https://x.y/a.png" style="width:300px" alt=""><p style="display:none">h</p></body></html>');
    for (const want of ["charset=UTF-8", 'name="viewport"', "PixelsPerInch", "xmlns:o=", 'width="300"', "mso-hide:all"]) {
      assert.ok(out.includes(want), want);
    }
  });

  it("idempotent", () => {
    const once = fix(read("bad.html"));
    assert.equal(fix(once), once);
  });

  it("preserves mso comments", () => {
    assert.ok(fix(read("bad.html")).includes('<!--[if mso]><table><tr><td style="mso-line-height-rule:exactly"><![endif]-->'));
  });

  it("reduces errors", () => {
    const html = read("bad.html");
    const b = lintHtml(html).summary;
    const a = lintHtml(fix(html)).summary;
    assert.ok(a.errors + a.warnings < b.errors + b.warnings);
  });

  it("calc arithmetic follows Python eval", () => {
    assert.equal(pyArith("100 + 20"), 120);
    assert.equal(pyArith("7 // 2"), 3);
    assert.equal(pyArith("-2 ** 2"), -4);
    assert.equal(pyArith("2 ** -1"), 0.5);
    assert.equal(pyArith("05 + 1"), null); // SyntaxError in Python
    assert.equal(pyArith("1 / 0"), null); // ZeroDivisionError
    assert.equal(pyArith("1 2"), null);
  });

  it("CLI writes output file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "caniemail-"));
    try {
      const outFile = path.join(dir, "out.html");
      const r = run("autofix.mjs", path.join(FIX, "bad.html"), "-o", outFile, "--json");
      const data = JSON.parse(r.stdout);
      assert.equal(data.output, outFile);
      assert.ok(readFileSync(outFile, "utf8").includes("PixelsPerInch"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("lookup", () => {
  it("verdict cli", () => {
    const data = JSON.parse(run("caniemail.mjs", "verdict", "gap", "background-color", "--json").stdout);
    const tiers = Object.fromEntries(data.map((d) => [d.slug, d.tier]));
    assert.ok(["safe", "partial", "minor"].includes(tiers["css-background-color"]));
    assert.ok(["avoid", "progressive"].includes(tiers["css-gap"]));
  });

  it("bugs cli", () => {
    assert.ok(run("caniemail.mjs", "bugs", "important", "--client", "gmail").stdout.includes("#13"));
  });
});

describe("python-compatible numbers", () => {
  it("rounding", () => {
    assert.equal(pyRound(2.5), 2);
    assert.equal(pyRound(3.5), 4);
    assert.equal(pyRound(-2.5), -2);
    assert.equal(pyRoundN(6.25, 1), 6.2);
    assert.equal(pyRoundN(2.675, 2), 2.67);
    assert.equal(pyFixed(1.25, 1), "1.2");
    assert.equal(pyFixed(0.5, 0), "0");
    assert.equal(pyFixed(99.95, 1), "100.0");
  });
});

// ---------------------------------------------------------------- parity with the Python scripts

const PY = ["python3", "python", "py"].find((p) => spawnSync(p, ["-c", "import sys; assert sys.version_info >= (3, 8)"]).status === 0);

describe("parity with Python scripts", { skip: PY ? false : "python3 not installed" }, () => {
  const both = (base, args) => {
    const env = { ...process.env, PYTHONHASHSEED: "0" };
    const p = spawnSync(PY, ["-I", path.join(SCRIPTS, base + ".py"), ...args], { encoding: "utf8", env });
    const n = spawnSync(process.execPath, [path.join(SCRIPTS, base + ".mjs"), ...args], { encoding: "utf8" });
    return [p, n];
  };
  // covered_by_fallback comes from a Python set (order varies per process): compare sorted.
  const norm = (s) => JSON.stringify(JSON.parse(s), (k, v) => (k === "covered_by_fallback" ? [...v].sort() : v));
  const cases = [
    ["lint", [path.join(FIX, "bad.html")]],
    ["lint", [path.join(FIX, "bad.html"), "--json"]],
    ["lint", [path.join(FIX, "good.html"), "--json", "--clients", "outlook-windows"]],
    ["diagnose", [path.join(FIX, "bad.html"), "--client", "gmail", "--symptom", "unstyled in the gmail app"]],
    ["diagnose", ["--client", "yahoo", "--json"]],
    ["autofix", [path.join(FIX, "bad.html"), "--dry-run", "--json"]],
    ["caniemail", ["verdict", "gap", "display:flex", "<video>", "@font-face", "--notes"]],
    ["caniemail", ["show", "css-max-width", "--history"]],
    ["caniemail", ["tiers"]],
    ["caniemail", ["client", "gmail", "--json"]],
  ];
  for (const [base, args] of cases) {
    it(`${base} ${args.map((a) => path.basename(a)).join(" ")}`, () => {
      const [p, n] = both(base, args);
      assert.equal(n.status, p.status, n.stderr);
      if (args.includes("--json")) assert.equal(norm(n.stdout), norm(p.stdout));
      else assert.equal(n.stdout, p.stdout);
    });
  }
});
