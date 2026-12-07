#!/usr/bin/env python3
"""Look up caniemail.com support data (stdlib only).

Commands
  verdict <feature...> [--notes]   one-line verdict per feature (worst first)
  show <feature> [--history]       full per-client table, notes, links, test files
  search <words...>                find features by name / keyword / tag
  tiers [--category C] [--tier T]  every feature grouped by verdict
  client <client> [--status n,a] [--category C]   what a client fails / half-supports
  bugs [words...] [--client C] [--open]           search known client bugs (hteumeuleu/email-bugs)
  test <feature>                   path of caniemail's own HTML test email for that feature
  clients                          client families, platforms and aliases

Global option (anywhere): --clients LIST   all (default) | major | aliases (gmail, outlook-windows,
  outlook.com, apple-mail, yahoo, samsung …) | family/platform. Comma-separate several.
  --json  machine-readable output for verdict/show/search/client/bugs.

A <feature> can be a slug (css-display-flex), title (display:flex), property (gap), tag (<video>),
at-rule (@media) or pseudo-class (:hover).
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core as core  # noqa: E402

FIXES = None


def fix_of(slug):
    fx = core.fixes().get(slug)
    return fx.get("fix") if isinstance(fx, dict) else fx


def verdict_record(f, targets):
    t, by = core.tier(f, targets)
    major = lambda es: [e for e in es if (e[0], e[1]) in core.MAJOR]  # noqa: E731
    minor = lambda es: [e for e in es if (e[0], e[1]) not in core.MAJOR]  # noqa: E731
    return {
        "slug": f["slug"], "title": f["title"], "tier": t, "verdict": core.TIER_LABEL[t],
        "meaning": core.TIER_DESC[t], "estimated_support": core.estimated_support(f),
        "fails_major": core.compress(major(by["n"]), targets), "fails_minor": core.compress(minor(by["n"]), targets),
        "partial_major": core.compress(major(by["a"]), targets), "partial_minor": core.compress(minor(by["a"]), targets),
        "collateral_notes": sorted(core.destructive_notes(f)),
        "notes": f.get("notes_by_num") or {}, "fix": fix_of(f["slug"]), "url": f["url"],
        "last_test_date": f.get("last_test_date"),
    }


def print_verdict(r, notes=False):
    est = r["estimated_support"]
    bits = []
    if r["fails_major"]:
        bits.append("NO (major): " + r["fails_major"])
    if r["fails_minor"]:
        bits.append("no (minor): " + r["fails_minor"])
    if r["partial_major"]:
        bits.append("partial (major): " + r["partial_major"])
    print(f"[{r['verdict']}] {r['title']} ({r['slug']}) - est. {est['y']}% yes/{est['a']}% partial - "
          + ("; ".join(bits) if bits else "supported in all targeted clients"))
    if r["collateral_notes"]:
        print(f"    ! collateral damage notes: {', '.join('#' + n for n in r['collateral_notes'])} (client drops more than this feature)")
    if notes:
        for k, v in r["notes"].items():
            print(f"    #{k}: {v}")
    if r["fix"] and r["tier"] not in ("safe",):
        print(f"    fix: {r['fix']}")


def cmd_verdict(a):
    recs = [verdict_record(core.get_feature(n), a.targets) for n in a.features]
    recs.sort(key=lambda r: -core.TIER_RANK[r["tier"]])
    if a.json:
        print(json.dumps(recs, indent=1, ensure_ascii=False))
        return
    for r in recs:
        print_verdict(r, a.notes)


def cmd_show(a):
    f = core.get_feature(" ".join(a.feature))
    r = verdict_record(f, a.targets)
    if a.json:
        r["stats"] = f["stats"]
        r.update({k: f.get(k) for k in ("description", "category", "keywords", "tags", "links", "test_url",
                                         "test_results_url", "notes", "body", "code_sample")})
        print(json.dumps(r, indent=1, ensure_ascii=False))
        return
    est = r["estimated_support"]
    print(f"# {f['title']}  ({f['slug']}, {f['category']})")
    if f.get("description"):
        print(f["description"])
    print(f"URL: {f['url']}   last tested: {f.get('last_test_date') or '?'}")
    if f.get("test_results_url"):
        print(f"Render screenshots: {f['test_results_url']}")
    if f.get("test_url"):
        local = os.path.join(core.DATA, "caniemail-tests", os.path.basename(f["test_url"]))
        print(f"Test email: {local if os.path.exists(local) else 'https://www.caniemail.com' + f['test_url']}")
    print(f"caniemail estimated support: {est['y']}% yes, {est['a']}% partial, {est['n']}% no, {est['u']}% unknown")
    print(f"VERDICT ({len(a.targets)} targeted client/platforms): {r['verdict']} - {r['meaning']}")
    if r["fix"]:
        print(f"Fix / alternative: {r['fix']}")
    print("\n## Support by client (latest tested version)")
    fams = core.clients().get("families", {})
    for fam, plats in sorted(f["stats"].items(), key=lambda kv: (fams.get(kv[0], {}).get("display_order", 99), kv[0])):
        for plat, versions in plats.items():
            ver, code, notes = core.latest(f, fam, plat)
            note_s = "".join(f" #{n}" for n in notes)
            major = "*" if (fam, plat) in core.MAJOR else " "
            line = f" {major}{core.label(fam, plat):34} {core.CODE_WORD.get(code, code):8}{note_s:8} (v{ver})"
            codes = [core.parse_value(v)[0] for v in versions.values()]
            if a.history and len(versions) > 1:
                line += "   history: " + ", ".join(f"{v}:{c}" for v, c in versions.items())
            elif len(set(codes)) > 1:
                fv, fc = next(iter(versions.items()))
                line += f"   (was {core.CODE_WORD.get(core.parse_value(fc)[0])} in v{fv})"
            print(line)
    print("  (* = major client)")
    if f.get("notes"):
        print(f"\nGeneral note: {f['notes']}")
    if f.get("notes_by_num"):
        print("\n## Notes")
        coll = core.destructive_notes(f)
        for k, v in f["notes_by_num"].items():
            print(f"  #{k}: {v}" + ("   <- COLLATERAL: client drops more than this feature" if k in coll else ""))
    if f.get("body"):
        print("\n## Details\n" + f["body"])
    if f.get("links"):
        print("\n## Links")
        for k, v in f["links"].items():
            print(f"  - {k}: {v}")


def cmd_search(a):
    hits = core.search(" ".join(a.words), limit=a.limit)
    if a.json:
        print(json.dumps([verdict_record(core.features()[s], a.targets) for s in hits], indent=1, ensure_ascii=False))
        return
    if not hits:
        print("no matches")
    for slug in hits:
        f = core.features()[slug]
        t, _ = core.tier(f, a.targets)
        print(f"{slug:42} {f['title'][:50]:50} [{core.TIER_LABEL[t]}]")


def tier_groups(targets, category=None):
    groups = {t[0]: [] for t in core.TIERS}
    for slug, f in sorted(core.features().items()):
        if category and f["category"] != category:
            continue
        t, by = core.tier(f, targets)
        groups[t].append((f, by))
    return groups


def cmd_tiers(a):
    groups = tier_groups(a.targets, a.category)
    for key, name, desc in core.TIERS:
        if a.tier and key != a.tier:
            continue
        items = groups[key]
        if not items:
            continue
        print(f"\n== {name} ({len(items)}) - {desc}")
        for f, by in items:
            maj = [e for e in by["n"] if (e[0], e[1]) in core.MAJOR]
            detail = ("no: " + core.compress(maj, a.targets)) if maj else ""
            print(f"  {f['title'][:45]:45} {f['slug']:40} {detail[:120]}")


def render_tiers_markdown(targets=None):
    targets = targets or core.resolve_clients("all")
    out = ["# caniemail support tiers (generated)", "",
           "Generated by `scripts/build_data.py`. Verdicts consider **every client caniemail tests** "
           "(maximum-compatibility target). Major clients: "
           + ", ".join(core.label(f, p) for f, p in core.MAJOR_CLIENTS) + ".",
           "Each client's latest tested version is used. `#n` = that feature's note "
           "(`caniemail.py show <slug>`). Regenerate rather than hand-edit.", "",
           "Contents: " + " · ".join(f"[{n}](#{n.lower().replace(' ', '-').replace(',', '')})" for _, n, _ in core.TIERS), ""]
    groups = tier_groups(targets)
    for key, name, desc in core.TIERS:
        items = groups[key]
        if not items:
            continue
        out += [f"## {name}", "", f"{desc} ({len(items)} features)", "",
                "| Feature | Slug | Est. yes% | Fails in major clients | Fails in minor clients |", "|---|---|---|---|---|"]
        for f, by in sorted(items, key=lambda x: (x[0]["category"], x[0]["title"].lower())):
            est = core.estimated_support(f)
            maj = [e for e in by["n"] if (e[0], e[1]) in core.MAJOR]
            mnr = [e for e in by["n"] if (e[0], e[1]) not in core.MAJOR]
            title = f["title"].replace("|", "\\|")
            out.append(f"| {title} | `{f['slug']}` | {est['y']} | {core.compress(maj, targets) or '-'} | "
                       f"{core.compress(mnr, targets) or '-'} |")
        out.append("")
    return "\n".join(out) + "\n"


def cmd_client(a):
    targets = core.resolve_clients(a.client)
    status = set(a.status.split(",")) if a.status else {"n", "a"}
    rows = []
    for fam, p in targets:
        for slug, f in sorted(core.features().items(), key=lambda kv: (kv[1]["category"], kv[0])):
            if a.category and f["category"] != a.category:
                continue
            lt = core.latest(f, fam, p)
            if lt and lt[1] in status:
                rows.append({"client": core.label(fam, p), "status": core.CODE_WORD[lt[1]], "slug": slug,
                             "title": f["title"], "category": f["category"],
                             "notes": {n: f["notes_by_num"].get(n, "") for n in lt[2]}})
    if a.json:
        print(json.dumps(rows, indent=1, ensure_ascii=False))
        return
    cur = None
    for r in rows:
        if r["client"] != cur:
            cur = r["client"]
            print(f"\n== {cur}")
        notes = "; ".join(f"#{k} {v}" for k, v in r["notes"].items())
        print(f"  {r['status']:8} {r['title'][:45]:45} {r['slug']:38} {notes[:160]}")


def cmd_bugs(a):
    bugs = core.email_bugs()
    terms = [w.lower() for w in a.words]
    fam_label = None
    if a.client:
        fams = {f for f, _ in core.resolve_clients(a.client)}
        lab = {"gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL"}
        fam_label = {lab.get(f, "Other clients") for f in fams}
        names = {core.SHORT_FAMILY.get(f, core.family_name(f)).lower() for f in fams}
    out = []
    for b in bugs:
        if a.open and b["state"] != "open":
            continue
        if fam_label and not (set(b["labels"]) & fam_label or any(n in b["title"].lower() for n in names)):
            continue
        hay = (b["title"] + " " + (b.get("body") or "")).lower()
        if terms and not all(t in hay for t in terms):
            continue
        out.append(b)
    if a.json:
        print(json.dumps(out, indent=1, ensure_ascii=False))
        return
    if not bugs:
        print("no email-bugs data bundled (run build_data.py)")
    for b in out[:a.limit]:
        print(f"#{b['number']:<4} [{b['state']:6}] {','.join(b['labels'])[:22]:22} {b['title']}\n       {b['url']}")
        if a.body and b.get("body"):
            print("       " + b["body"][:700].replace("\n", "\n       "))
    print(f"\n{len(out)} match(es)")


def cmd_test(a):
    f = core.get_feature(" ".join(a.feature))
    if not f.get("test_url"):
        print("no test file recorded")
        return
    local = os.path.join(core.DATA, "caniemail-tests", os.path.basename(f["test_url"]))
    print(local if os.path.exists(local) else "https://www.caniemail.com" + f["test_url"])
    if f.get("test_results_url"):
        print("screenshots: " + f["test_results_url"])


def cmd_clients(a):
    fams = core.clients().get("families", {})
    for fam, d in sorted(fams.items(), key=lambda kv: (kv[1].get("display_order", 99), kv[0])):
        plats = sorted({p for f, p in core.all_client_pairs() if f == fam})
        print(f"{fam:16} {d.get('name', fam):22} platforms: {', '.join(plats)}")
    print("\nmajor: " + ", ".join(f"{f}/{p}" for f, p in core.MAJOR_CLIENTS))
    print("aliases: " + ", ".join(sorted(core.ALIASES)))


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    clients = "all"
    if "--clients" in argv:
        i = argv.index("--clients")
        clients = argv[i + 1]
        del argv[i:i + 2]
    as_json = "--json" in argv
    argv = [x for x in argv if x != "--json"]
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("verdict"); s.add_argument("features", nargs="+"); s.add_argument("--notes", action="store_true"); s.set_defaults(fn=cmd_verdict)
    s = sub.add_parser("show"); s.add_argument("feature", nargs="+"); s.add_argument("--history", action="store_true"); s.set_defaults(fn=cmd_show)
    s = sub.add_parser("search"); s.add_argument("words", nargs="+"); s.add_argument("--limit", type=int, default=15); s.set_defaults(fn=cmd_search)
    s = sub.add_parser("tiers"); s.add_argument("--category", choices=["css", "html", "image", "others"])
    s.add_argument("--tier", choices=[t[0] for t in core.TIERS]); s.set_defaults(fn=cmd_tiers)
    s = sub.add_parser("client"); s.add_argument("client"); s.add_argument("--status")
    s.add_argument("--category", choices=["css", "html", "image", "others"]); s.set_defaults(fn=cmd_client)
    s = sub.add_parser("bugs"); s.add_argument("words", nargs="*"); s.add_argument("--client"); s.add_argument("--open", action="store_true")
    s.add_argument("--body", action="store_true"); s.add_argument("--limit", type=int, default=30); s.set_defaults(fn=cmd_bugs)
    s = sub.add_parser("test"); s.add_argument("feature", nargs="+"); s.set_defaults(fn=cmd_test)
    s = sub.add_parser("clients"); s.set_defaults(fn=cmd_clients)
    a = ap.parse_args(argv)
    a.targets = core.resolve_clients(clients)
    a.json = as_json
    a.fn(a)


if __name__ == "__main__":
    main()
