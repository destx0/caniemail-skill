# caniemail skill

An [Agent Skill](https://agentskills.io) that makes HTML emails work in
**every** email client: Gmail (incl. apps with non-Google accounts), Outlook (incl. classic Windows/Word),
Apple Mail, Yahoo/AOL, Samsung, Proton, GMX/WEB.DE and more. Built for agents: every command has `--json`
output and meaningful exit codes. Works with any agent that loads `SKILL.md` skills (Claude Code, Claude.ai,
Google Antigravity, …) on Windows, macOS and Linux.

Runs on **Node 18+ or Python 3.8+**, whichever your project has. Every script exists as `scripts/<name>.mjs`
(Node) and `scripts/<name>.py` (Python) with identical options, output and exit codes. Neither needs any
packages installed.

Powered by:
- the full [caniemail.com](https://www.caniemail.com) dataset ([hteumeuleu/caniemail](https://github.com/hteumeuleu/caniemail)):
  308 features, 48 client/platforms, every note, render-screenshot links and the 159 test emails,
- the [hteumeuleu/email-bugs](https://github.com/hteumeuleu/email-bugs) tracker (154 known client bugs),
- curated per-client guides (engine, symptom → cause → fix) and fix recipes.

## What it does

| Script | Purpose |
|---|---|
| `lint email.html\|email.mjml` | Pre-send gate. Detects every caniemail feature used (with line numbers), grades it for all clients, and runs client-quirk rules (Gmail 102 KB clipping, 16 KB `<style>` limit, relative URLs, VML namespaces, Outlook DPI scaling, web-font fallback, missing alt/width, Gmail-app class-only styling…). Exit 1 on errors. `--json`, `--clients`, `--fail-on`, `--ignore`. |
| `diagnose email.html --client gmail --symptom "…"` | Only that client's problems, why (the caniemail note), and the fix, plus a ranked symptom checklist and matching known bugs. |
| `autofix email.html -o out.html` | Safe automatic rewrites: colours → hex (incl. the space-separated syntax that makes Gmail drop all CSS), rem → px, CSS variables, `calc()`, CSS comments, `<style>` inlining, head boilerplate (charset, viewport, Apple, Office DPI, `xmlns:v/o`), `<img width>`, `mso-hide`, `mso-line-height-rule`. Idempotent; MSO conditional comments preserved. Re-lints and lists what needs manual fixing. |
| `caniemail verdict\|show\|search\|tiers\|client\|bugs\|test` | Look up any feature, client or known bug. |

Grading is data-driven. It parses caniemail's notes for scope: "padding only on table cells" flags padding on
`<a>` but not on `<td>`. It recognises fallbacks you already wrote (VML, MSO ghost tables, hex before `rgba()`).
It also flags *collateral damage*, where a client drops more than the feature itself.

In the table, `lint` means `node scripts/lint.mjs` or `python3 scripts/lint.py`, and likewise for the others.

## Install

The release zip `caniemail-skill.zip` contains a single `caniemail/` folder. Unzip it into your agent's skills
directory, so that you end up with `<skills dir>/caniemail/SKILL.md`:

| Agent | One project (commit it to share) | All your projects |
|---|---|---|
| Claude Code | `.claude/skills/` | `~/.claude/skills/` |
| Google Antigravity | `.agents/skills/` | `~/.gemini/config/skills/` |
| Claude.ai | upload the zip under Settings → Capabilities → Skills | |
| Other `SKILL.md` agents | wherever they look for skills | |

macOS / Linux:

```bash
mkdir -p .claude/skills && unzip caniemail-skill.zip -d .claude/skills/     # Claude Code
mkdir -p .agents/skills && unzip caniemail-skill.zip -d .agents/skills/     # Antigravity

# or straight from git
git clone https://github.com/destx0/caniemail-skill .agents/skills/caniemail
```

Windows (PowerShell):

```powershell
Expand-Archive caniemail-skill.zip -DestinationPath .claude\skills          # Claude Code
Expand-Archive caniemail-skill.zip -DestinationPath .agents\skills          # Antigravity
Expand-Archive caniemail-skill.zip -DestinationPath "$HOME\.gemini\config\skills"   # Antigravity, global
```

`Expand-Archive` creates the folders. To use one copy for both agents, install it in one place and point the other
at it with a symlink or junction.

Requirements: Node 18+ **or** Python 3.8+. MJML input also needs `mjml` on PATH or `npx`. On Windows, Python is
usually `python` or `py -3` rather than `python3`.

## Try it

```bash
# Node
node scripts/lint.mjs tests/fixtures/bad.html
node scripts/diagnose.mjs tests/fixtures/bad.html --client gmail --symptom "unstyled in the gmail app"
node scripts/autofix.mjs tests/fixtures/bad.html -o fixed.html
node scripts/caniemail.mjs verdict gap display:flex @font-face prefers-color-scheme --notes
node --test tests/skill.test.mjs

# Python: same commands with .py (on Windows: python or py -3)
python3 scripts/lint.py tests/fixtures/bad.html
python3 -m unittest discover -s tests
```

CI runs both suites on Linux, macOS and Windows, plus a Node-only run on Windows with Python removed.

When Python is installed, the Node test suite also runs both ports on the same inputs and checks that the outputs
match. Change both ports together.

## Update the data

```bash
git clone --depth 1 https://github.com/hteumeuleu/caniemail ../caniemail-src
node scripts/build_data.mjs ../caniemail-src        # or: python3 scripts/build_data.py ../caniemail-src
```

Either script writes the same files, refreshes email-bugs and regenerates the references.

## Release

```bash
git archive --format=zip --prefix=caniemail/ -o caniemail-skill.zip HEAD
```

Then attach `caniemail-skill.zip` to a GitHub release.

## Credits

Support data: [Can I email](https://www.caniemail.com) and [email-bugs](https://github.com/hteumeuleu/email-bugs)
by Rémi Parmentier and contributors (MIT). Please contribute data fixes upstream.
