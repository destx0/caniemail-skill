#!/usr/bin/env python3
"""Explain why an email breaks (or may break) in ONE client: only that client's issues,
with the cause and the fix, plus the client's known quirks and matching known bugs.

Usage:
  diagnose.py email.html --client gmail
  diagnose.py email.mjml --client outlook-windows --symptom "button is square and text is Times New Roman"
  diagnose.py email.html --client yahoo --json
  diagnose.py --client gmail                      # no file: client briefing (checklist + top failures)

--client accepts aliases (gmail, gmail-ios, outlook, outlook-windows, outlook.com, new-outlook,
apple-mail, iphone, yahoo, aol, samsung, proton, gmx, web.de, …) or family/platform.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core as core  # noqa: E402

STOP = set("the a an and or of in on to is it my our not no with for are be this that does doesn't dont don't "
           "isn't email emails mail client looks look shows show when why broken breaking break".split())


def words(s):
    return {w for w in re.findall(r"[a-z0-9@:#.-]{2,}", (s or "").lower()) if w not in STOP}


def guide_keys(targets):
    fams = dict.fromkeys(f for f, _ in targets)  # first-seen order, deterministic (a set is not)
    keys = [f for f in fams if f in core._load("client-guides.json")]
    if not keys:
        keys = ["_regional"]
    return keys


BUG_LABEL = {"gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL"}


def related_bugs(targets, issues, symptom, limit=8):
    fams = {f for f, _ in targets}
    labels = {BUG_LABEL.get(f, "Other clients") for f in fams}
    names = {core.SHORT_FAMILY.get(f, core.family_name(f)).lower() for f in fams}
    plats = {core.SHORT_PLATFORM.get(p, p).lower() for _, p in targets}
    terms = words(symptom)
    for i in issues:
        terms |= words(i["title"])
        for o in i["occurrences"][:3]:
            terms |= {w for w in words(o.get("snippet")) if len(w) > 3}
    scored = []
    for b in core.email_bugs():
        if not (set(b.get("labels", [])) & labels or any(n in b["title"].lower() for n in names)):
            continue
        hay = words(b["title"]) | words((b.get("body") or "")[:600])
        score = len(terms & hay) * 2 + len(terms & words(b["title"])) * 3
        if any(p in b["title"].lower() for p in plats):
            score += 1
        if b["state"] == "open":
            score += 1
        if score > 1:
            scored.append((score, b))
    scored.sort(key=lambda x: -x[0])
    return [b for _, b in scored[:limit]]


def checklist(targets, issues, symptom):
    guides = core._load("client-guides.json")
    detected_ids = {i["id"] for i in issues}
    if any(i["clients"].get("collateral") for i in issues):
        detected_ids.add("collateral")
    terms = words(symptom)
    items = []
    for key in guide_keys(targets):
        for it in guides[key]["checklist"]:
            score = 0
            if it.get("detect") in detected_ids:
                score += 10
            if terms:
                score += 2 * len(terms & words(it["symptom"] + " " + it["cause"]))
            items.append((score, key, it))
    items.sort(key=lambda x: -x[0])
    return items


def briefing(targets):
    """Top features that fail in this client (no file given)."""
    out = []
    for slug, f in core.features().items():
        by = core.support_by_client(f, targets)
        if by["n"]:
            out.append((len(by["n"]), f))
    out.sort(key=lambda x: (-x[0], x[1]["title"]))
    return [f for _, f in out]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?")
    ap.add_argument("--client", required=True)
    ap.add_argument("--symptom", default="")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    targets = core.resolve_clients(a.client)
    target_names = sorted({core.label(f, p) for f, p in targets})
    guides = core._load("client-guides.json")

    issues = []
    rep = None
    if a.file:
        import lint
        rep = lint.run(a.file, a.client)
        issues = rep["issues"]
    checks = checklist(targets, issues, a.symptom)
    bugs = related_bugs(targets, issues, a.symptom)

    if a.json:
        out = {
            "client": a.client, "targets": target_names,
            "engine": {k: guides[k]["engine"] for k in guide_keys(targets)},
            "summary": rep["summary"] if rep else None,
            "breaks": [i for i in issues if i["severity"] in ("error", "warning")],
            "differs": [i for i in issues if i["severity"] == "info"],
            "checklist": [dict(it, detected=score >= 10, guide=key) for score, key, it in checks],
            "known_bugs": [{k: b[k] for k in ("number", "title", "state", "url", "labels")} for b in bugs],
        }
        if not a.file:
            out["most_unsupported"] = [{"slug": f["slug"], "title": f["title"]} for f in briefing(targets)[:40]]
        print(json.dumps(out, indent=1, ensure_ascii=False))
        return 0 if not rep or not rep["summary"]["errors"] else 1

    print(f"# Diagnosis for {a.client}: {', '.join(target_names)}")
    for k in guide_keys(targets):
        print(f"\nEngine: {guides[k]['engine']}")
    if rep:
        s = rep["summary"]
        print(f"\n{s['errors']} error(s), {s['warnings']} warning(s), {s['infos']} info for this client "
              f"({s['size_bytes']/1024:.1f} KB).")
        br = [i for i in issues if i["severity"] in ("error", "warning")]
        if br:
            print("\n## Will break / degrade here (fix these first)")
            for i in br:
                lines = sorted({o['line'] for o in i['occurrences'] if o.get('line')})
                print(f"\n- [{i['severity'].upper()}] {i['title']} ({i['id']})"
                      + (f" lines {', '.join(map(str, lines[:6]))}" if lines else ""))
                print(f"  Why: {i['message']}")
                for k, v in i.get("notes", {}).items():
                    print(f"  Note #{k}: {v[:240]}")
                for o in i["occurrences"][:2]:
                    print(f"  > {o['snippet']}")
                if i.get("fix"):
                    print(f"  Fix: {i['fix']}")
        diff = [i for i in issues if i["severity"] == "info"]
        if diff:
            print("\n## Renders differently / partial support (check if it matters)")
            for i in diff:
                print(f"- {i['title']} ({i['id']}): {i['message'][:300]}")
                for k, v in list(i.get("notes", {}).items())[:3]:
                    print(f"    #{k}: {v[:200]}")
        if not br and not diff:
            print("\nNo client-specific problems detected in the markup. See the checklist for runtime causes.")
    else:
        top = briefing(targets)
        print(f"\n## {len(top)} caniemail features are unsupported in at least one targeted platform. Most common:")
        print("  " + ", ".join(f"{f['title']}" for f in top[:45]))
    print("\n## Client checklist (symptom -> cause -> fix)" + (" — ranked for your symptom" if a.symptom else ""))
    for score, key, it in checks[:14]:
        flag = "DETECTED " if score >= 10 else ""
        print(f"- {flag}{it['symptom']}\n    cause: {it['cause']}\n    fix:   {it['fix']}")
    if bugs:
        print("\n## Possibly related known client bugs (github.com/hteumeuleu/email-bugs)")
        for b in bugs:
            print(f"- #{b['number']} [{b['state']}] {b['title']}  {b['url']}")
    print("\nMore: references/clients/<client>.md, references/fixes.md")
    return 1 if rep and rep["summary"]["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
