# caniemail skill

An [Agent Skill](https://docs.claude.com/en/docs/agents-and-tools/agent-skills) that makes HTML emails work in
**every** email client: Gmail (incl. apps with non-Google accounts), Outlook (incl. classic Windows/Word),
Apple Mail, Yahoo/AOL, Samsung, Proton, GMX/WEB.DE and more. Built for agents: every command has `--json`
output and meaningful exit codes.

Powered by:
- the full [caniemail.com](https://www.caniemail.com) dataset ([hteumeuleu/caniemail](https://github.com/hteumeuleu/caniemail)):
  308 features, 48 client/platforms, every note, render-screenshot links and the 159 test emails,
- the [hteumeuleu/email-bugs](https://github.com/hteumeuleu/email-bugs) tracker (154 known client bugs),
- curated per-client guides (engine, symptom → cause → fix) and fix recipes.

## What it does

| Script | Purpose |
|---|---|
| `scripts/lint.py email.html\|email.mjml` | Pre-send gate. Detects every caniemail feature used (with line numbers), grades it for all clients, and runs client-quirk rules (Gmail 102 KB clipping, 16 KB `<style>` limit, relative URLs, VML namespaces, Outlook DPI scaling, web-font fallback, missing alt/width, Gmail-app class-only styling…). Exit 1 on errors. `--json`, `--clients`, `--fail-on`, `--ignore`. |
| `scripts/diagnose.py email.html --client gmail --symptom "…"` | Only that client's problems, why (the caniemail note), and the fix, plus a ranked symptom checklist and matching known bugs. |
| `scripts/autofix.py email.html -o out.html` | Safe automatic rewrites: colours → hex (incl. the space-separated syntax that makes Gmail drop all CSS), rem → px, CSS variables, `calc()`, CSS comments, `<style>` inlining, head boilerplate (charset, viewport, Apple, Office DPI, `xmlns:v/o`), `<img width>`, `mso-hide`, `mso-line-height-rule`. Idempotent; MSO conditional comments preserved. Re-lints and lists what needs manual fixing. |
| `scripts/caniemail.py verdict\|show\|search\|tiers\|client\|bugs\|test` | Look up any feature, client or known bug. |

Grading is data-driven. It parses caniemail's notes for scope: "padding only on table cells" flags padding on
`<a>` but not on `<td>`. It recognises fallbacks you already wrote (VML, MSO ghost tables, hex before `rgba()`).
It also flags *collateral damage*, where a client drops more than the feature itself.

## Install

```bash
# Claude Code (personal skill)
git clone https://github.com/destx0/caniemail-skill ~/.claude/skills/caniemail
```

For Claude.ai, zip this folder and upload it under Settings → Capabilities → Skills. Python 3.8+ only; MJML input
needs `mjml` on PATH or `npx`.

## Try it

```bash
python3 scripts/lint.py tests/fixtures/bad.html
python3 scripts/diagnose.py tests/fixtures/bad.html --client gmail --symptom "unstyled in the gmail app"
python3 scripts/autofix.py tests/fixtures/bad.html -o /tmp/fixed.html
python3 scripts/caniemail.py verdict gap display:flex @font-face prefers-color-scheme --notes
python3 -m unittest discover -s tests
```

## Update the data

```bash
git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src
python3 scripts/build_data.py /tmp/caniemail-src      # also refreshes email-bugs + generated references
```

## Credits

Support data: [Can I email](https://www.caniemail.com) and [email-bugs](https://github.com/hteumeuleu/email-bugs)
by Rémi Parmentier and contributors (MIT). Please contribute data fixes upstream.
