# caniemail skill

An [Agent Skill](https://docs.claude.com/en/docs/agents-and-tools/agent-skills) for Claude that answers **"which HTML/CSS can I use in email, and which should I avoid?"** It is grounded in the full [caniemail.com](https://www.caniemail.com) dataset: 308 features × 40+ email clients (Gmail, Outlook, Apple Mail, Yahoo, Samsung Email and more).

It is a conversion of [hteumeuleu/caniemail](https://github.com/hteumeuleu/caniemail) (data snapshot: upstream commit `cb8109c`, 2026-09-16) into a self-contained skill:

- `SKILL.md`: when to use it, how to read verdicts, conventional email-safe alternatives
- `scripts/caniemail.py`: stdlib-only CLI
  - `verdict gap display:flex "<video>"`: **SAFE / USE, CHECK NOTES / NEEDS OUTLOOK FALLBACK / PROGRESSIVE / AVOID**, with the failing clients and notes
  - `show position`: full per-client support table, notes and history
  - `audit email.html --notes`: scans an email's HTML and CSS and flags every risky feature, worst first
  - `tiers`, `client gmail/ios`, `search`, `clients`
  - `--clients apple-mail,gmail` re-targets verdicts to your audience
- `data/features.json`, `data/clients.json`: the parsed caniemail data
- `references/support-tiers.md`: every feature grouped by verdict
- `scripts/build_data.py`: refresh from upstream

## Install

```bash
# Claude Code (personal skill)
git clone https://github.com/destx0/caniemail-skill ~/.claude/skills/caniemail
```

For Claude.ai, zip this folder and upload it under Settings → Capabilities → Skills.

## Try it

```bash
python3 scripts/caniemail.py verdict gap display:flex @font-face prefers-color-scheme
python3 scripts/caniemail.py audit my-email.html --notes
python3 scripts/caniemail.py --clients apple-mail,gmail verdict :hover
```

## Update the data

```bash
git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src
python3 scripts/build_data.py /tmp/caniemail-src
```

## Credits

All support data comes from [Can I email](https://www.caniemail.com) by Rémi Parmentier and contributors, MIT licensed. Please contribute data fixes upstream.
