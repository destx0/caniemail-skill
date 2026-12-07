#!/usr/bin/env python3
"""Lint an email (HTML or MJML) for email-client compatibility. Built as a pre-send gate.

Usage:
  lint.py email.html                      # human-readable report, worst first
  lint.py email.mjml                      # compiles with the MJML CLI first, then lints
  lint.py email.html --json               # machine-readable (for agents / CI)
  lint.py email.html --clients gmail      # only issues affecting Gmail (all platforms)
  lint.py email.html --fail-on warning    # exit non-zero on warnings too
  cat email.html | lint.py -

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
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core as core  # noqa: E402
from _analyze import analyze, SEV_RANK  # noqa: E402

LEVELS = {"never": 99, "error": 3, "warning": 2, "info": 1}


def mjml_source_checks(src):
    """Checks on the MJML source itself (complements the compiled-HTML lint)."""
    import re
    out = []
    for m in re.finditer(r"<mj-style(?![^>]*inline\s*=\s*\"inline\")[^>]*>(.*?)</mj-style>", src, re.S):
        body = re.sub(r"@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}", "", m.group(1))
        if re.search(r"[.#\w][^{}]*\{[^}]*:", body):
            line = src[:m.start()].count("\n") + 1
            out.append({"type": "rule", "id": "mjml-style-not-inline", "slug": None, "severity": "warning",
                        "title": "<mj-style> rules not inlined",
                        "message": ("Non-media rules in <mj-style> without inline=\"inline\" stay in a <style> block, which "
                                    "Gmail apps with non-Google accounts and several webmails drop. Use "
                                    "<mj-style inline=\"inline\"> for base styles; keep media/hover in a separate <mj-style>."),
                        "clients": {"fail": ["Gmail iOS/Android (non-Google accounts)", "some webmails"], "partial": [],
                                    "collateral": [], "covered_by_fallback": []},
                        "client_keys": ["gmail/android", "gmail/ios"], "notes": {},
                        "occurrences": [{"line": line, "snippet": "<mj-style>"}], "occurrence_count": 1,
                        "fallback_detected": None, "fix": None, "source": "mjml", "url": None})
    if "<mj-font" in src and not re.search(r"font-family=\"[^\"]*(sans-serif|serif|monospace)", src):
        out.append({"type": "rule", "id": "mjml-font-fallback", "slug": None, "severity": "warning",
                    "title": "<mj-font> used without a generic fallback in font-family",
                    "message": ("Web fonts from <mj-font> don't load in Gmail, Outlook (all) and Yahoo. Make sure every "
                                "font-family (mj-all / mj-text / mj-button) ends with a system stack, e.g. "
                                "font-family=\"Inter, Helvetica, Arial, sans-serif\"."),
                    "clients": {"fail": ["Gmail", "Outlook", "Yahoo"], "partial": [], "collateral": [], "covered_by_fallback": []},
                    "client_keys": [], "notes": {}, "occurrences": [], "occurrence_count": 0,
                    "fallback_detected": None, "fix": None, "source": "mjml", "url": None})
    return out


def run(path, clients="all", ignore=(), only_clients=None):
    html, meta = core.load_input(path)
    targets = core.resolve_clients(clients)
    rep = analyze(html, targets, ignore=set(ignore), meta=meta)
    if meta.get("mjml"):
        rep["issues"] = mjml_source_checks(meta["mjml"]) + rep["issues"]
        rep["issues"].sort(key=lambda i: -SEV_RANK[i["severity"]])
        for s in ("error", "warning", "info"):
            rep["summary"][s + "s"] = sum(1 for i in rep["issues"] if i["severity"] == s)
    rep["summary"]["source"] = meta.get("source")
    rep["summary"]["clients"] = clients
    rep["_html"] = html
    return rep


def format_text(rep, min_level="info", out=sys.stdout):
    s = rep["summary"]
    status = "FAIL" if s["errors"] else ("PASS with warnings" if s["warnings"] else "PASS")
    print(f"{status}: {s['errors']} error(s), {s['warnings']} warning(s), {s['infos']} info  |  "
          f"{s['size_bytes']/1024:.1f} KB, {s['features_detected']} features detected, clients={s['clients']}"
          + (", source=MJML (compiled)" if s.get("source") == "mjml" else ""), file=out)
    floor = LEVELS[min_level]
    for i in rep["issues"]:
        if SEV_RANK[i["severity"]] < floor:
            continue
        lines = sorted({o["line"] for o in i["occurrences"] if o.get("line")})
        where = f" (line {', '.join(map(str, lines[:6]))}{'…' if len(lines) > 6 else ''})" if lines else ""
        print(f"\n{i['severity'].upper():7} [{i['id']}] {i['title']}{where}", file=out)
        if i["message"]:
            print(f"        {i['message']}", file=out)
        for o in i["occurrences"][:3]:
            print(f"        > {o['snippet']}", file=out)
        for k, v in i.get("notes", {}).items():
            print(f"        #{k}: {v[:220]}", file=out)
        if i.get("fix"):
            print(f"        FIX: {i['fix']}", file=out)
    if min_level == "info" and rep["safe_features"]:
        print(f"\nOK ({len(rep['safe_features'])} features fully supported): " + ", ".join(rep["safe_features"]), file=out)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--clients", default="all")
    ap.add_argument("--fail-on", default="error", choices=list(LEVELS))
    ap.add_argument("--ignore", default="")
    ap.add_argument("--min", default="info", choices=["info", "warning", "error"])
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    try:
        rep = run(a.file, a.clients, [x.strip() for x in a.ignore.split(",") if x.strip()])
    except (OSError, SystemExit) as e:
        print(f"lint: {e}", file=sys.stderr)
        return 2
    if a.json:
        out = {k: v for k, v in rep.items() if not k.startswith("_")}
        print(json.dumps(out, indent=1, ensure_ascii=False))
    else:
        format_text(rep, a.min)
    worst = max([SEV_RANK[i["severity"]] for i in rep["issues"]] or [0])
    return 1 if worst >= LEVELS[a.fail_on] else 0


if __name__ == "__main__":
    sys.exit(main())
