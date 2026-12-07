---
name: caniemail
description: Email-client support data for HTML and CSS (the full caniemail.com dataset, 300+ features × 40+ clients), with a CLI that gives use / fallback / avoid verdicts and audits email HTML. Use this whenever someone is writing, reviewing, debugging or converting an HTML email (newsletter, transactional or marketing template, MJML / React Email / Maizzle / Foundation output, email signature), or asks whether a CSS property, HTML element, attribute, media query, selector, unit or image format works in Gmail, Outlook, Apple Mail, Yahoo, Samsung Email or other mail clients. Also use it for "why does my email look broken in Outlook / Gmail", dark mode in email, web fonts in email, responsive email layout, AMP or BIMI questions, and any "can I use X in email" question, even when caniemail is not named. Prefer it over answering from memory, because support changes and the notes hold the real caveats.
---

# Can I email…

This skill bundles the full data from [caniemail.com](https://www.caniemail.com) ([github.com/hteumeuleu/caniemail](https://github.com/hteumeuleu/caniemail), MIT). It covers support tables for 308 HTML/CSS/image features across Gmail, Outlook, Apple Mail, Yahoo, Samsung Email, AOL, ProtonMail, Fastmail, Thunderbird, GMX, WEB.DE, Orange, SFR, LaPoste, Mail.ru, HEY and more. Use it to give grounded answers on **which properties to use, which need a fallback, and which to avoid** in HTML email.

Email rendering is unlike the web. Classic Outlook for Windows renders with Microsoft Word, Gmail rewrites your CSS, and Yahoo strips things. Memory of "what works" goes stale fast and misses partial-support details. Look the feature up with the bundled data instead of guessing, and cite the specific clients and notes in your answer.

## The tool

All commands run with the system Python (stdlib only). Run them from the skill directory:

```bash
S=<this skill's directory>            # e.g. ~/.claude/skills/caniemail
python3 $S/scripts/caniemail.py verdict gap display:flex "<video>" @font-face   # quick verdicts, worst first
python3 $S/scripts/caniemail.py show position              # full per-client table + notes + history
python3 $S/scripts/caniemail.py search dark mode           # find feature slugs by name/keyword
python3 $S/scripts/caniemail.py audit email.html --notes   # scan an email's HTML/CSS, flag risky features
python3 $S/scripts/caniemail.py tiers --category css --tier avoid   # browse everything by verdict
python3 $S/scripts/caniemail.py client gmail/ios           # what a specific client fails / half-supports
python3 $S/scripts/caniemail.py clients                    # client keys and platforms
```

Features can be named loosely: a slug (`css-display-flex`), a title (`display:flex`), a property (`gap`), a tag (`<video>` or `video`), an at-rule (`@media`) or a pseudo-class (`:hover`). If a name is ambiguous, the tool lists candidates. Use `search` and retry.

**Who you're targeting changes the answer.** Verdicts default to the high-market-share "key" clients: Apple Mail (iOS, macOS), Gmail (web, iOS, Android), Outlook (classic Windows, Outlook.com, macOS, iOS, Android), Yahoo (web, iOS, Android) and Samsung Email. If the user names an audience, pass it with `--clients`. Examples: `--clients apple-mail,gmail` for a consumer iPhone-heavy list, `--clients key,gmx,web-de` for a German audience, `--clients all` for everything. An internal email for a company that runs on Outlook is a very different target from a newsletter to iPhone users.

## Reading a verdict

| Verdict | Meaning | What to tell the user |
|---|---|---|
| **SAFE** | Supported in every targeted client | Use it. |
| **USE, CHECK NOTES** | Nothing fails outright, but some client only partially supports it | Usually fine. Read the `#n` notes, because they hold the catch (e.g. "padding only on table cells in Outlook"). |
| **NEEDS OUTLOOK FALLBACK** | Works everywhere except classic Outlook for Windows (Word engine) | Use it with an Outlook fallback (MSO conditional comment, VML or table equivalent), or accept the degraded look there. |
| **PROGRESSIVE ENHANCEMENT ONLY** | Most targets support it, some don't | Only if the email still reads and works without it. |
| **AVOID** | Fails in a large part of the audience | Use the conventional alternative (below). |
| **UNKNOWN** | No test data for the targeted clients | Say so. Don't guess. |

How the data works, so you can explain it accurately:

- Each client/platform lists tested versions. The **latest listed version** is the current state. `show` prints "(was X in vY)" when support changed, which is useful for "it used to work".
- Codes: `y` supported, `a` partial, `n` not supported, `u` unknown. `#n` points to a note on that feature. Always read the notes before calling something supported or not, because many "partial" entries are really "broken in a specific way".
- **"Not supported with non Google accounts"** in Gmail notes means Gmail apps showing a non-Gmail account (Outlook.com, Yahoo, IMAP) through the Gmail app (often called GANGA). In those apps `<style>` is dropped, so only inline styles survive.
- "caniemail est. N%" is caniemail.com's own *Estimated support*: the share of all listed client/platforms supporting it, not market-share weighted. Lean on the verdict and the named clients more than this number.
- "Outlook Windows (classic)" is Outlook 2007–2021/365 desktop on the Word engine. The *new* Outlook for Windows and Outlook.com share the web engine, so use `outlook/outlook-com` as its proxy.
- Data reflects caniemail's tests as of the bundled snapshot (see `last tested` in `show`). For anything business-critical, recommend a real render test (Litmus, Email on Acid, testi@).

## Workflow

**"Can I use X in email?"**: run `verdict X --notes`, or `show X` for the full table. Answer with the verdict, the specific clients that fail or partially support it, the relevant notes, and the alternative if it's risky. Give the caniemail URL from `show` so they can see the page.

**Writing a new email**: before choosing a technique (layout, buttons, backgrounds, fonts, dark mode, interactivity), run `verdict` on the candidates, prefer SAFE / CHECK-NOTES ones, and put fallbacks in for the rest. After writing it, run `audit` on the output and fix or justify every AVOID and PROGRESSIVE hit.

**Reviewing / debugging an existing email**: run `audit file.html --notes` (use `-` to read stdin). It detects tags, attributes, inline and `<style>` CSS (properties, values, functions, units, at-rules, media features, pseudo-classes, combinators), image formats and links. It skips code inside `<!--[if mso]>` blocks because that is Outlook-only by design. Report the problems worst-first, each with the affected clients and a concrete fix. The audit matches patterns rather than fully parsing CSS. Treat a hit as "this feature is used here" and confirm by eye when it matters. For "it breaks in client Y", also run `client Y` to see everything Y doesn't support.

**Broad questions** ("what CSS is safe in email?", "what should I avoid?"): read `references/support-tiers.md`, a generated table of every feature grouped by verdict for the key clients. Or run `tiers` with `--category` / `--tier` / `--clients`.

## Conventional alternatives

When something lands in AVOID or PROGRESSIVE, these are the standard replacements. Verify each with `verdict`, which is cheap.

| Instead of | Use |
|---|---|
| `display:flex` / `grid`, `gap`, `float` for layout | Nested `<table role="presentation">` with `cellpadding`/`cellspacing`/`width`/`align`/`valign`. For responsive multi-column, inline-block "hybrid/fluid" columns with MSO ghost tables for Outlook. |
| `position`, `top/left`, `z-index`, overlays | Table layout. For text over an image, use a background image on a `<td>` plus VML for Outlook. |
| `margin` for spacing | `padding` on `<td>` (Outlook only pads table cells), or spacer rows. |
| `background-image` / gradients | `background-color` (or the `bgcolor` attribute) as the base, then the image or gradient as enhancement, with VML `<v:rect>/<v:fill>` for classic Outlook. |
| `border-radius` buttons | Bulletproof buttons: padded `<a>` in a `<td>`, plus a VML `<v:roundrect>` for Outlook if corners matter. |
| `@font-face`, `@import`, `<link>` fonts | Web font plus a robust system font stack. Assume fallback fonts in Gmail, Outlook and Yahoo. Outlook may need `mso-font-alt` or an MSO-only font-family. |
| CSS variables, `calc()`, `clamp()/min()/max()` | Literal values. Precompute at build time. |
| `rem`, `vw/vh` units | `px` (and `%` for widths). |
| `<svg>` inline, `<picture>`, `srcset`, WebP/AVIF | `<img>` with PNG / JPG / GIF and explicit `width`. Serve 2× images scaled down via the `width` attribute. |
| `<video>`, `<audio>` | Animated GIF or a linked poster image with a play button. |
| `<form>`, `<input>`, `<button>` | Link out to a web page. Treat interactive (checkbox-hack) emails as progressive with a full fallback. |
| `prefers-color-scheme`, `color-scheme` meta | Design to survive forced dark-mode inversion (transparent PNG logos with outlines, no pure-black-on-white assumptions). Use the media query only as enhancement for Apple Mail and others. |
| `::before/::after`, `:hover`, `:has()`, sibling selectors | Real markup in the HTML. Treat hover effects as nice-to-have only. |
| `<style>` alone for critical styles | **Inline the critical styles.** Gmail with non-Google accounts drops `<style>`, as do some webmails. Use `<style>` for media queries and enhancements. |
| `<body>` styling | Put backgrounds and widths on a full-width wrapper `<table>` or `<div>`. Several clients replace `<body>`. |
| `<base>` / anchors (`#id`) | Absolute URLs. Anchor jumps are unreliable in Gmail iOS, Yahoo and Samsung. |

## Files

- `scripts/caniemail.py`: the query / verdict / audit CLI. Run with `--help` for options.
- `data/features.json`: every feature: `title`, `description`, `category` (css/html/image/others), `keywords`, `last_test_date`, `url`, `notes`, `notes_by_num`, `links`, `body`, and `stats` → `{family: {platform: {version: "y|a|n|u [#note…]"}}}` (versions in tested order, last = latest). Query with `jq` or Python if the CLI doesn't cover a question.
- `data/clients.json`: client families, their platforms, display names.
- `references/support-tiers.md`: generated overview of all features by verdict (key clients). It is long, so grep it or jump to a section rather than reading it end to end.
- `scripts/build_data.py`: refresh the data from upstream: `git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src && python3 scripts/build_data.py /tmp/caniemail-src`. Run this if the user wants the latest data or the bundled snapshot looks old.
