# MJML: compatibility guide

MJML already generates table layouts, MSO ghost tables and VML for section backgrounds, so most layout
problems disappear. The remaining risks come from custom CSS, `mj-raw`, fonts and attributes MJML passes through.

## Workflow

1. Write / edit the `.mjml` source.
2. `python3 scripts/lint.py email.mjml`. The script compiles with the MJML CLI (`mjml` on PATH, otherwise
   `npx --yes mjml`), lints the compiled HTML, and adds MJML-source checks (`mjml-style-not-inline`,
   `mjml-font-fallback`). Line numbers refer to the **compiled HTML**. Map them back by the snippet shown.
3. Fix issues **in the MJML source** (see the table). `autofix.py email.mjml -o email.html` can post-process the
   compiled output as a safety net (colours, units, variables, head boilerplate), but the source stays the truth.
4. Re-run lint until it passes (exit code 0). Use `--json` in agent loops.

## Source-level rules

| Risk | Do this in MJML |
|---|---|
| Base styles in `<mj-style>` are lost in Gmail apps with non-Google accounts | `<mj-style inline="inline">` for base rules; keep `@media`/`:hover` in a separate plain `<mj-style>`. Prefer component attributes (`color`, `font-size`, `padding`) over classes. |
| Web fonts (`<mj-font>`) don't load in Gmail/Outlook/Yahoo | Keep `<mj-font>` but end every `font-family` with a system stack: `<mj-all font-family="Inter, Helvetica, Arial, sans-serif" />`. |
| `css-class` + `<mj-style>` used for layout | Use `mj-section`/`mj-column`/`mj-group` widths instead of CSS layout. Never flex/grid. |
| `mj-raw` with modern HTML (`<svg>`, `<video>`, `<button>`, forms) | Same rules as hand-written HTML: lint flags them in the compiled output. Use images / links. |
| Colours | Hex only in attributes (`background-color="#0a66c2"`). No `rgb(0 0 0 / .5)`. |
| `mj-image` | Set `width` (MJML writes the width attribute Outlook needs), `alt`, absolute `src` (https), JPG/PNG/GIF. |
| `mj-button` | Rounded corners are square in classic Outlook (acceptable). Use `inner-padding`, not CSS padding on the link. For rounded Outlook buttons put a VML `v:roundrect` in `mj-raw` (references/fixes.md#buttons). |
| `mj-section background-url` | Fine: MJML emits VML for Outlook. Always also set `background-color`. |
| `mj-hero` | Uses VML in Outlook; keep a `background-color` and a readable text colour. |
| `mj-carousel` / `mj-accordion` | Interactive, CSS-checkbox based: works in Apple Mail and some others, falls back to first image / expanded content elsewhere. Make sure the fallback is acceptable. |
| Dark mode | Same as HTML (references/fixes.md#dark-mode); put dark overrides in a plain `<mj-style>`. |
| Size / Gmail clipping | Compile with minification (`mjml -m` or `minify: true`) and keep the output < ~100 KB. |
| `mj-head` attributes | `<mj-attributes>` + `<mj-all>` are compiled to inline styles, so they are the most robust way to style globally. |

## Useful MJML head

```xml
<mjml>
  <mj-head>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="16px" line-height="24px" color="#333333" />
    </mj-attributes>
    <mj-style inline="inline">
      .footer a { color: #666666; text-decoration: underline; }
    </mj-style>
    <mj-style>
      @media (max-width: 480px) { .hide-mobile { display: none !important; mso-hide: all !important; } }
    </mj-style>
  </mj-head>
  <mj-body background-color="#f4f4f4" width="600px">
    …
  </mj-body>
</mjml>
```
