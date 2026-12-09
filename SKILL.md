---
name: caniemail
description: Make HTML emails render correctly in every email client (Gmail, Outlook incl. classic Windows/Word, Apple Mail, Yahoo, AOL, Samsung, Proton, GMX…) using the full caniemail.com support dataset plus scripts that lint, diagnose and auto-fix emails. Use this whenever an agent writes, edits, reviews or debugs an HTML or MJML email (newsletter, transactional, marketing template, signature), before sending or committing one, when someone asks whether a CSS property / HTML element / media query / image format works in email, or reports that an email "looks broken", "is unstyled", "ignores my CSS" or "looks different" in a specific client such as Gmail or Outlook, including dark mode, web fonts, buttons, backgrounds, responsive layout and Gmail clipping. Prefer it over memory: client support changes and the notes hold the real caveats.
license: MIT
compatibility: Any agent that loads SKILL.md skills (Claude Code, Claude.ai, Google Antigravity, …) on Windows, macOS or Linux. Needs Node 18+ or Python 3.8+, no packages.
---

# Can I email: maximum-compatibility email toolkit

Goal: **the email works everywhere**, including classic Outlook for Windows (Word engine) and Gmail apps
with non-Google accounts. This skill bundles caniemail.com's full data (308 features × 48 client/platforms,
every note, the test emails), the hteumeuleu/email-bugs tracker (154 known client bugs) and curated per-client
guides. Four scripts turn this into answers. No installs needed (MJML input needs the `mjml` CLI or `npx`).

**Runtime: Node or Python, whichever exists.** Every script ships twice with identical options, output and exit
codes: `scripts/<name>.mjs` (Node 18+, no npm packages) and `scripts/<name>.py` (Python 3.8+, stdlib only). Check
once with `node --version` / `python3 --version`, then use that runtime for everything. With `S=<skill dir>`:

```bash
node    $S/scripts/lint.mjs email.html     # Node
python3 $S/scripts/lint.py  email.html     # Python
```

**Windows** works the same (PowerShell or cmd). Python is usually `python` or `py -3` there, not `python3`; forward
slashes in paths are fine. Pass emails as file paths rather than piping them to `-`: Windows PowerShell 5.1 re-encodes
piped text and mangles non-ASCII characters. Output is UTF-8 with `\n` line endings on every OS.

Below, `lint`, `diagnose`, `autofix` and `caniemail` mean the `.mjs` or `.py` file for your runtime. Messages that
say `autofix.py` or `caniemail.py` apply equally to the `.mjs` version. All scripts accept `--json`.

| Task | Command |
|---|---|
| Gate an email before send/commit | `lint email.html` (or `.mjml`) → exit 0 = pass, 1 = errors |
| "Why does it break in Gmail/Outlook/…?" | `diagnose email.html --client gmail [--symptom "…"]` |
| Fix what can be fixed automatically | `autofix email.html -o email.fixed.html` |
| "Can I use X in email?" | `caniemail verdict X --notes` / `caniemail show X` |
| What does client Y not support? | `caniemail client gmail` / `diagnose --client gmail` |
| Known bugs for a client | `caniemail bugs <words> --client outlook` |

## Agent workflow: writing or changing an email

1. **Write it with safe patterns.** Tables for layout, inline styles, hex colours, px units, JPG/PNG/GIF,
   absolute https URLs. Copy from `references/fixes.md` (container, hybrid columns, bulletproof buttons, VML
   backgrounds, fonts, dark mode, boilerplate). For MJML, read `references/mjml.md`.
2. **Auto-fix:** `autofix email.html --in-place` (or `-o`). It converts colours, including the space-separated
   `rgb(0 0 0 / .5)` syntax that makes Gmail drop the whole `<style>`. It also converts rem→px, resolves CSS
   variables and simple `calc()`, strips CSS comments, inlines `<style>` rules (keeping `@media`/`:hover`) and adds
   the charset/viewport/Apple/Office-DPI head boilerplate and `xmlns:v/o`. It adds `width` attributes to images
   and `mso-hide:all` / `mso-line-height-rule`. Its output is idempotent and leaves MSO comments untouched.
   Add `--tables` to reset layout tables.
3. **Lint:** `lint email.html --json`. Fix every `error` by hand using each issue's `fix` and
   `references/fixes.md`, then re-run until exit code 0. Review `warning`s and fix them unless they're intentional
   enhancements (e.g. `border-radius` square in Outlook is fine). Silence a deliberate one with
   `<!-- caniemail-ignore: css-border-radius -->` or `--ignore`, and say why.
4. Report what changed and any remaining warnings honestly. Recommend a real render test (Litmus / Email on Acid)
   for important sends: this is static analysis, not rendering.

## Agent workflow: "it's broken in <client>"

Run `diagnose email.html --client <client> --symptom "<what the user sees>"`. It shows **only that client's**
problems: what breaks, with the caniemail note explaining why and the fix. It adds the client's engine summary,
a symptom → cause → fix checklist ranked by your symptom (items already found in the markup are marked
DETECTED) and matching known bugs from email-bugs. Fix the DETECTED causes first. If nothing in the markup
explains it, walk the checklist (runtime causes such as dark-mode inversion, image blocking, Gmail
clipping after ESP tracking, auto-linking). Deeper per-client reading: `references/clients/<client>.md` (full
unsupported-feature table, collateral-damage notes, bug list).

Client names: `gmail`, `gmail-ios`, `gmail-android`, `outlook` (all), `outlook-windows`/`outlook-classic`,
`outlook.com`/`new-outlook`, `outlook-mac`, `apple-mail`/`iphone`, `yahoo`, `aol`, `samsung`, `proton`, `gmx`,
`web.de`, `orange`, `sfr`, `thunderbird`, or `family/platform` (`caniemail clients` lists all).

## How severities are decided (so you can explain them)

- **error** = fails in a *major* client (Apple Mail, Gmail web/iOS/Android, Outlook classic/Outlook.com/mac/iOS/
  Android, Yahoo, Samsung) with no fallback in the email, **or** causes *collateral damage* (the client drops more
  than the feature, e.g. Gmail removing the whole `<style>` block).
- **warning** = fails only in minor clients, or a decorative/enhancement feature fails (shadows, radius, hover, web
  fonts, dark-mode queries), or a known quirk (missing alt, no charset, Gmail-app styling via classes only).
- **info** = partial support worth knowing, or a feature that's silently ignored without visible harm.

The grading is data-driven, beyond simple yes/no:
- **Notes set the scope.** caniemail notes are parsed for scope. "Outlook: padding only on table cells" means
  padding on a `<td>` passes and padding on an `<a>` is an error. "`auto` value not supported" means only
  `margin:auto` is flagged.
- **Fallbacks are recognised.** Fallbacks in the email count: VML (`v:rect`, `v:roundrect`) and MSO ghost
  tables cover classic Outlook. A hex declaration before an `rgba()`, or a `background-color` next to a
  gradient, downgrades the issue.
- **Media-query rules are scoped.** Rules inside `@media` aren't graded for clients that ignore media queries.
  Zero/`auto`/`none` resets are harmless.

Default target is **all** clients. Narrow it only if the user says their audience is limited: `--clients major`,
`--clients gmail,apple-mail`.

## Answering "can I use X?"

`caniemail verdict gap display:flex "<video>" @font-face --notes` gives one line per feature (worst
first): SAFE · USE, CHECK NOTES · NEEDS OUTLOOK FALLBACK · FAILS IN MINOR CLIENTS · PROGRESSIVE ENHANCEMENT ONLY · AVOID,
with the failing major and minor clients, the notes, collateral warnings and the fix. `show X` prints every client's
latest result (`*` marks major clients), version history ("was yes in v2019"), notes, links, the caniemail test
email (`data/caniemail-tests/`) and the render-screenshot URL. Always name the specific clients and quote the
relevant note. Cite the caniemail URL. Broad overview: `references/support-tiers.md` (grep it; it's long).

## Reading the data correctly

- The **latest listed version** per client/platform is current. `y` yes, `a` partial (read the `#n` note), `n` no, `u` unknown.
- "**Not supported with non Google accounts**" refers to Gmail apps showing Outlook.com/Yahoo/IMAP accounts, which
  have no `<style>` support. The fix is inline styles.
- "Outlook Windows (classic)" = Outlook 2007–2021/365 desktop (Word). New Outlook for Windows ≈ Outlook.com.
- "Estimated support %" is caniemail's share of client/platforms, not market-share weighted.
- Data snapshot: `data/SOURCE.json`. Refresh: `git clone --depth 1 https://github.com/hteumeuleu/caniemail ce-src`,
  then `node scripts/build_data.mjs ce-src` (or `python3 scripts/build_data.py ce-src`; both write identical files).
  This regenerates the data, the bugs and all generated references.

## Files

- `scripts/{lint,diagnose,autofix,caniemail,build_data}.{mjs,py}`: entry points (`--help`), Node and Python.
- Shared modules, one per runtime: `_core` (data, clients, verdicts), `_doc` (HTML/CSS parser with line numbers),
  `_analyze` (feature detection + grading), `_rules` (client quirk rules), `_colors` (colour → hex). Node-only
  helpers: `_py.mjs` (Python-compatible rounding/ordering so both ports print the same thing), `_cli.mjs` (argument
  parsing), `_entities.json` (HTML entity table).
- `data/features.json` (all caniemail fields + stats), `clients.json`, `email-bugs.json`, `fixes.json` (fix per
  feature), `client-guides.json` (engine + symptom checklist per client), `caniemail-tests/` (159 test emails).
- `references/fixes.md`: copy-ready compatible patterns. **Read when fixing.**
- `references/mjml.md`: MJML-specific rules and workflow.
- `references/clients/*.md`: per-client deep dive (gmail, outlook, apple-mail, yahoo, aol, samsung-email,
  protonmail, thunderbird, regional-and-others).
- `references/support-tiers.md`: all features by verdict. `references/caniemail-news.md`: data change log.
- `tests/`: `node --test tests/skill.test.mjs` and/or `python3 -m unittest discover -s tests`. Run after changing
  scripts. Change both ports together: when Python is installed, the Node suite also checks the two produce the same output.
