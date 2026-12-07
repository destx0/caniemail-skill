# Fix recipes (maximum-compatibility patterns)

Copy-ready replacements for features that fail in major clients. Each section is referenced by
`fix` hints in `lint.py` / `diagnose.py` (`references/fixes.md#<section>`). All patterns work in classic
Outlook for Windows (Word engine), Gmail incl. non-Google accounts, Apple Mail, Yahoo/AOL and Samsung.

Contents: [container](#container) · [columns](#columns) · [spacing](#spacing) · [buttons](#buttons) ·
[background-images](#background-images) · [fonts](#fonts) · [dark-mode](#dark-mode) · [responsive](#responsive) ·
[images](#images) · [lists](#lists) · [colors](#colors) · [boilerplate](#boilerplate)

## boilerplate

```html
<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
  <title>Subject line</title>
  <!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
  <!--[if mso]><style>body, table, td, p, a, span { font-family: Arial, Helvetica, sans-serif !important; }</style><![endif]-->
  <style>
    /* enhancements only: everything critical is inline */
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font: inherit !important; }
    @media screen and (max-width: 620px) { .stack { display: block !important; width: 100% !important; max-width: 100% !important; } }
  </style>
</head>
<body style="margin:0; padding:0; word-spacing:normal;">
  <div role="article" aria-roledescription="email" lang="en" style="background-color:#f4f4f4;">
    <!-- container goes here -->
  </div>
</body>
</html>
```

Why: charset, viewport and the Apple meta stop garbling and auto-scaling; the Office XML fixes 120-DPI scaling;
the MSO style block avoids the Times New Roman fallback; the background lives on a wrapper because several
clients replace `<body>`. (`autofix.py` adds the meta/Office parts when missing.)

## container

Centred, fluid up to 600px. `max-width` is ignored on `<table>` in Apple Mail iOS and only honoured on `<table>`
in classic Outlook, so a div carries max-width and an MSO ghost table carries the fixed width for Outlook.

```html
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<div style="max-width:600px; margin:0 auto;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;" bgcolor="#ffffff">
    <tr><td style="padding:24px;">…</td></tr>
  </table>
</div>
<!--[if mso]></td></tr></table><![endif]-->
```

## columns

Hybrid (fluid) columns: side by side on wide screens, stacked on narrow ones, **without** media queries (so it
works in Gmail with non-Google accounts too). Replaces `display:flex`, `grid`, `float`, `flex-wrap`, `gap`.

```html
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="font-size:0; padding:0 12px;">
  <!--[if mso]><table role="presentation" width="576" cellpadding="0" cellspacing="0" border="0"><tr><td width="288" valign="top"><![endif]-->
  <div class="stack" style="display:inline-block; width:100%; max-width:288px; vertical-align:top;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="padding:12px; font-family:Arial, sans-serif; font-size:16px; line-height:24px; text-align:left;">Column 1</td>
    </tr></table>
  </div>
  <!--[if mso]></td><td width="288" valign="top"><![endif]-->
  <div class="stack" style="display:inline-block; width:100%; max-width:288px; vertical-align:top;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="padding:12px; font-family:Arial, sans-serif; font-size:16px; line-height:24px; text-align:left;">Column 2</td>
    </tr></table>
  </div>
  <!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
```

`font-size:0` on the parent removes the whitespace gap between inline-blocks (reset the font size inside).
For a fixed (non-stacking) layout, plain `<td width="…">` cells are simplest.

## spacing

- Use `padding` on `<td>` only (classic Outlook ignores padding on `<div>`, `<p>`, `<a>`; caniemail css-padding#1).
- Replace `gap` with cell padding or a spacer cell: `<td width="16" style="width:16px; font-size:0; line-height:0;">&nbsp;</td>`.
- Vertical spacer row: `<tr><td height="24" style="height:24px; font-size:0; line-height:0; mso-line-height-rule:exactly;">&nbsp;</td></tr>`.
- Avoid negative margins and `margin:auto` (Outlook css-margin#1/#4); centre with `align="center"`.
- Paragraph spacing: `<p style="margin:0 0 16px 0;">` is fine (margin on `<p>` works); reset `margin:0` explicitly.

## buttons

Bulletproof button: the whole padded cell is coloured and the link fills it. Rounded in modern clients, square
in classic Outlook (acceptable). Add the VML variant if rounded corners in Outlook matter.

```html
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr>
  <td align="center" bgcolor="#0a66c2" style="border-radius:6px; background-color:#0a66c2;">
    <a href="https://example.com/cta" target="_blank"
       style="display:inline-block; padding:12px 28px; font-family:Arial, sans-serif; font-size:16px; line-height:20px;
              color:#ffffff; text-decoration:none; font-weight:bold; border-radius:6px; mso-padding-alt:0;">
      <!--[if mso]><i style="mso-font-width:150%; mso-text-raise:18pt;">&nbsp;</i><![endif]-->
      <span style="mso-text-raise:9pt;">Get started</span>
      <!--[if mso]><i style="mso-font-width:150%;">&nbsp;</i><![endif]-->
    </a>
  </td>
</tr></table>
```

VML rounded button for classic Outlook (needs `xmlns:v`/`xmlns:o` on `<html>`):

```html
<!--[if mso]>
<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="https://example.com/cta"
  style="height:44px; v-text-anchor:middle; width:200px;" arcsize="14%" stroke="f" fillcolor="#0a66c2">
  <w:anchorlock/>
  <center style="color:#ffffff; font-family:Arial, sans-serif; font-size:16px; font-weight:bold;">Get started</center>
</v:roundrect>
<![endif]-->
<!--[if !mso]><!-->
  … the HTML button above …
<!--<![endif]-->
```

Never use `<button>` / `<input type="submit">` (unsupported in most Outlooks and Yahoo iOS).

## background-images

Always: a solid `bgcolor` + `background-color` close to the image (images blocked, Outlook without VML), the
image URL in quotes, absolute https. Text over the image must be live text on a readable colour.

```html
<td background="https://example.com/hero.jpg" bgcolor="#1d3557" width="600" valign="top"
    style="background-image:url('https://example.com/hero.jpg'); background-color:#1d3557; background-size:cover; background-position:center;">
  <!--[if gte mso 9]>
  <v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:600px; height:300px;">
    <v:fill type="frame" src="https://example.com/hero.jpg" color="#1d3557" />
    <v:textbox inset="0,0,0,0">
  <![endif]-->
  <div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="padding:40px; font-family:Arial, sans-serif; font-size:28px; line-height:34px; color:#ffffff;">Headline</td>
    </tr></table>
  </div>
  <!--[if gte mso 9]></v:textbox></v:rect><![endif]-->
</td>
```

Gradients: declare `background-color` first, then `background-image:linear-gradient(...)`; for Outlook use
`<v:fill type="gradient" color="#start" color2="#end" angle="90" />`. Caveat: Gmail Android ignores gradients
inline in `background-image` (caniemail css-linear-gradient#3, email-bugs#135).

## fonts

Web fonts load only in Apple Mail, iOS Mail, Samsung (partly), Thunderbird and a few others; never in Gmail,
Outlook (any) or Yahoo. Treat them as enhancement:

```html
<!--[if !mso]><!-->
<style>@font-face { font-family:'Inter'; font-style:normal; font-weight:400; src:url('https://example.com/inter.woff2') format('woff2'); }</style>
<!--<![endif]-->
<!--[if mso]><style>body, table, td, p, a, span, h1, h2, h3 { font-family: Arial, Helvetica, sans-serif !important; }</style><![endif]-->
…
<td style="font-family:'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
```

Use `font-weight` 400/700 (classic Outlook rounds <600 to normal, >=600 to bold). Font sizes in px.

## dark-mode

Clients do one of three things: nothing (Gmail web, Yahoo), partial invert (Outlook.com, Gmail Android, Outlook
apps), or full invert (Gmail iOS, Outlook Windows 365 in dark mode). Apple Mail respects `color-scheme` and
`prefers-color-scheme`. You cannot opt out of Gmail app inversion, so design for it:

- Logos/icons: transparent PNG with a thin light outline or glow so they survive on dark backgrounds.
- Avoid text baked into images over coloured backgrounds; avoid pure `#000000`/`#ffffff` pairs (inversion makes harsh results).
- Enhancement for Apple Mail / Outlook.com:

```html
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) { .dm-bg { background-color:#121212 !important; } .dm-text { color:#eeeeee !important; } }
  [data-ogsc] .dm-text { color:#eeeeee !important; }      /* Outlook.com dark mode */
  [data-ogsb] .dm-bg { background-color:#121212 !important; }
</style>
```

## responsive

Desktop-first: the email must look right with **no** media queries (classic Outlook, Gmail non-Google accounts,
some webmails). Then enhance with simple queries: `@media screen and (max-width: 620px)` only (no nesting,
no height or orientation queries: Yahoo/AOL keep only screen/min/max-width/height, Outlook.com removes nested
ones). Use `!important` in media-query rules to beat inline styles. Hide with
`display:none; mso-hide:all; max-height:0; overflow:hidden;` and wrap mobile-only blocks in `<!--[if !mso]><!-->`.

## images

```html
<img src="https://example.com/hero@2x.jpg" width="600" height="300" alt="Describe the image"
     style="display:block; width:100%; max-width:600px; height:auto; border:0; outline:none; text-decoration:none;">
```

- Formats: JPG, PNG, GIF only (no WebP/AVIF/SVG/HEIC: classic Outlook and Outlook macOS fail). Animated GIF: frame 1
  must work alone (Outlook 2007–2016).
- Always a numeric `width` attribute (Outlook ignores CSS width on `<img>`), `display:block` to kill gaps, alt text.
- Absolute `https://` URLs; no `data:` base64 (Gmail strips), no `srcset`/`<picture>` (use one 2× image).
- Image maps (`<map>`) are unreliable: slice into separately linked images.

## lists

`<ul>`/`<ol>` work but indentation differs (Outlook adds its own margins). Reset and set explicitly:
`<ul style="margin:0 0 16px 24px; padding:0;">` with `<li style="margin:0 0 8px 0;">`. For pixel-perfect bullets
use a two-cell table row: `<td width="20" valign="top">&bull;</td><td>Text</td>`.

## colors

Use 6-digit hex everywhere (`#1a1a1a`). `rgb()`/`rgba()` fail in classic Outlook, and the space-separated syntax
`rgb(0 0 0 / 50%)` makes Gmail drop the **entire** `<style>` block or `style` attribute (caniemail css-rgb#3,
css-rgba#2). For translucency, pre-blend against the background, or declare a hex fallback first:
`background-color:#7f7f7f; background-color:rgba(0,0,0,0.5);` (`autofix.py --only colors` does this).
Modern colour functions (`oklch()`, `lab()`, `color-mix()`, `light-dark()`) → hex.
