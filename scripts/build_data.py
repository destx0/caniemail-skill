#!/usr/bin/env python3
"""Rebuild the skill's data + generated references from upstream sources.

Usage:
    git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src
    python3 scripts/build_data.py /tmp/caniemail-src            # also fetches hteumeuleu/email-bugs
    python3 scripts/build_data.py /tmp/caniemail-src --no-bugs  # offline: keep bundled email-bugs.json

Writes (generated, don't hand-edit):
    data/features.json            every _features/*.md: all front-matter fields + body
    data/clients.json             client families, platforms, display names
    data/email-bugs.json          github.com/hteumeuleu/email-bugs issues (title, labels, state, body excerpt)
    data/caniemail-tests/*.html   caniemail's own test emails (what each feature was tested with)
    data/SOURCE.json              upstream commit + build date
    references/support-tiers.md   every feature grouped by verdict (all clients)
    references/clients/*.md       per-client guides (engine, checklist, unsupported features, bugs)
    references/caniemail-news.md  index of caniemail.com news posts (data change log)

Hand-maintained (never overwritten): data/fixes.json, data/client-guides.json, references/fixes.md, references/mjml.md

Stdlib only. The repo's front matter is YAML in "flow" style with tabs, bare keys and trailing
commas, so it is normalised into JSON rather than parsed with a YAML library.
"""
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import _core  # noqa: E402,F401  (switches stdio to UTF-8 on Windows)


# --------------------------------------------------------------------------- front matter

def split_front_matter(text):
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", text, re.S)
    if not m:
        raise ValueError("no front matter")
    return m.group(1), m.group(2).strip()


def flow_to_json(src):
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == '"':
            j = i + 1
            while j < n and src[j] != '"':
                j += 2 if src[j] == "\\" else 1
            out.append(src[i:j + 1])
            i = j + 1
        elif c == "'":
            j, buf = i + 1, []
            while j < n:
                if src[j] == "'" and j + 1 < n and src[j + 1] == "'":
                    buf.append("'"); j += 2; continue
                if src[j] == "'":
                    break
                buf.append(src[j]); j += 1
            out.append(json.dumps("".join(buf)))
            i = j + 1
        elif re.match(r"[A-Za-z0-9_.\-]", c):
            j = i
            while j < n and re.match(r"[A-Za-z0-9_.\- #]", src[j]) and src[j] not in ":,}]":
                j += 1
            out.append(json.dumps(src[i:j].strip()))
            i = j
        else:
            out.append(c)
            i += 1
    js = re.sub(r",(\s*[}\]])", r"\1", "".join(out))
    return json.loads(js)


def scalar(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        return json.loads(v) if v[0] == '"' else v[1:-1].replace("''", "'")
    return v


def parse_front_matter(fm):
    data, key, buf = {}, None, []

    def flush():
        if key is None:
            return
        raw = "\n".join(buf).strip()
        data[key] = flow_to_json(raw) if raw.startswith(("{", "[")) else scalar(raw)

    depth = 0
    for line in fm.splitlines():
        m = re.match(r"^([\"']?)([A-Za-z_][\w-]*)\1:[ \t]*(.*)$", line)
        if m and depth == 0:
            flush()
            key, buf = m.group(2), [m.group(3)]
        else:
            buf.append(line)
        depth += sum(1 if ch in "{[" else -1 if ch in "}]" else 0 for ch in re.sub(r'"(\\.|[^"\\])*"', "", line))
    flush()
    return data


def load_dir(path):
    items = {}
    for name in sorted(os.listdir(path)):
        if not name.endswith(".md") or name.startswith("_"):
            continue
        with open(os.path.join(path, name), encoding="utf-8") as f:
            fm, body = split_front_matter(f.read())
        try:
            d = parse_front_matter(fm)
        except Exception as e:  # noqa: BLE001
            raise SystemExit(f"failed to parse {name}: {e}")
        d["_body"] = body
        items[name[:-3]] = d
    return items


def load_nicenames(path):
    out, section = {}, None
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            if not line.startswith(" "):
                section = line.split(":")[0].strip()
                out[section] = {}
            else:
                k, v = line.strip().split(":", 1)
                out[section][k.strip()] = scalar(v)
    return out


def _deep_sort(v):
    if isinstance(v, dict):
        return {k: _deep_sort(v[k]) for k in sorted(v)}
    if isinstance(v, list):
        return [_deep_sort(x) for x in v]
    return v


def sorted_features(features):
    """Sort every key for stable diffs, EXCEPT the version keys in stats[family][platform]: those keep
    upstream order (oldest -> newest), because the last one is the latest tested version. Sorting them
    as strings would put "5.1" after "12.2"."""
    out = {}
    for slug in sorted(features):
        rec = {}
        for k in sorted(features[slug]):
            v = features[slug][k]
            if k == "stats" and isinstance(v, dict):
                rec[k] = {fam: ({p: dict(vers) if isinstance(vers, dict) else vers for p, vers in sorted(plats.items())}
                                if isinstance(plats, dict) else plats)
                          for fam, plats in sorted(v.items())}
            else:
                rec[k] = _deep_sort(v)
        out[slug] = rec
    return out


def as_list(v):
    if v is None or v == "":
        return []
    if isinstance(v, list):
        return v
    return [x.strip() for x in str(v).split(",") if x.strip()]


# --------------------------------------------------------------------------- email-bugs

def fetch_email_bugs():
    issues, page = [], 1
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if not token and shutil.which("gh"):
        try:
            token = subprocess.run([shutil.which("gh"), "auth", "token"], capture_output=True, text=True,
                                   timeout=10).stdout.strip() or None
        except Exception:  # noqa: BLE001
            token = None
    while True:
        url = f"https://api.github.com/repos/hteumeuleu/email-bugs/issues?state=all&per_page=100&page={page}"
        req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "caniemail-skill"})
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        with urllib.request.urlopen(req, timeout=60) as r:
            batch = json.load(r)
        if not batch:
            break
        issues += batch
        page += 1
        if page > 20:
            break
    out = []
    for i in issues:
        if "pull_request" in i:
            continue
        labels = [l["name"] for l in i.get("labels", [])]
        out.append({"number": i["number"], "title": i["title"], "state": i["state"], "labels": labels,
                    "url": i["html_url"], "created": i["created_at"][:10], "updated": i["updated_at"][:10],
                    "comments": i.get("comments", 0), "body": (i.get("body") or "")[:1500]})
    out.sort(key=lambda b: -b["number"])
    return out


# --------------------------------------------------------------------------- client references

GUIDE_FAMILIES = {"gmail": ["gmail"], "outlook": ["outlook"], "apple-mail": ["apple-mail"], "yahoo": ["yahoo"],
                  "aol": ["aol"], "samsung-email": ["samsung-email"], "protonmail": ["protonmail"],
                  "thunderbird": ["thunderbird"]}
BUG_LABEL = {"gmail": "Gmail", "outlook": "Outlook", "apple-mail": "Apple Mail", "yahoo": "Yahoo", "aol": "AOL"}


def render_client_md(core, key, fams, guides, bugs):
    g = guides.get(key) or guides.get("_regional")
    feats = core.features()
    pairs = [(f, p) for f, p in core.all_client_pairs() if f in fams]
    out = [f"# {g['name'] if key in guides else ', '.join(core.family_name(f) for f in fams)}", "",
           "Generated by `scripts/build_data.py` from caniemail data + `data/client-guides.json` + email-bugs. "
           "For a specific email run `scripts/diagnose.py email.html --client " + (key if key != "_regional" else fams[0]) + "`.", "",
           "## Rendering engine", "", g["engine"], "",
           "## Symptom → cause → fix", "", "| Symptom | Cause | Fix | Auto-detected by |", "|---|---|---|---|"]
    for it in g["checklist"]:
        out.append(f"| {it['symptom']} | {it['cause']} | {it['fix']} | {('`' + it['detect'] + '`') if it.get('detect') else '-'} |")
    out += ["", f"## Features not (fully) supported — latest tested versions", "",
            "Codes: **no** = not supported, **partial** = see note. Platforms: " + ", ".join(core.label(f, p) for f, p in pairs) + ".", ""]
    header = "| Feature | Slug | " + " | ".join(core.label(f, p) for f, p in pairs) + " | Notes |"
    out += [header, "|" + "---|" * (len(pairs) + 3)]
    coll_rows = []
    for slug, f in sorted(feats.items(), key=lambda kv: (kv[1]["category"], kv[1]["title"].lower())):
        cells, notes_used, bad = [], set(), False
        for fam, p in pairs:
            lt = core.latest(f, fam, p)
            if not lt:
                cells.append("–")
                continue
            ver, code, ns = lt
            if code in ("n", "a"):
                bad = True
            notes_used |= set(ns)
            cells.append({"y": "yes", "n": "**no**", "a": "partial", "u": "?"}[code] + "".join(f" #{n}" for n in ns))
        if not bad:
            continue
        notes_txt = "<br>".join(f"#{n}: {f['notes_by_num'].get(n, '')}" for n in sorted(notes_used, key=lambda x: int(x) if x.isdigit() else 0))
        title = f["title"].replace("|", "\\|")
        out.append(f"| {title} | `{slug}` | " + " | ".join(cells) + f" | {notes_txt.replace('|', '/')} |")
        coll = core.destructive_notes(f) & notes_used
        if coll:
            coll_rows.append((f, coll))
    if coll_rows:
        out += ["", "## Collateral damage (client drops more than the feature itself)", ""]
        for f, nums in coll_rows:
            for n in sorted(nums):
                out.append(f"- **{f['title']}** (`{f['slug']}`) #{n}: {f['notes_by_num'][n]}")
    labels = {BUG_LABEL.get(f, "Other clients") for f in fams}
    names = {core.SHORT_FAMILY.get(f, core.family_name(f)).lower() for f in fams}
    rel = [b for b in bugs if set(b["labels"]) & labels and (labels != {"Other clients"} or any(n in b["title"].lower() for n in names))]
    if rel:
        out += ["", f"## Known bugs from hteumeuleu/email-bugs ({len(rel)})", ""]
        for b in rel:
            out.append(f"- [#{b['number']}]({b['url']}) [{b['state']}] {b['title']}")
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------- main

def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 1:
        raise SystemExit(__doc__)
    src = args[0]
    no_bugs = "--no-bugs" in sys.argv
    raw = load_dir(os.path.join(src, "_features"))
    clients_raw = load_dir(os.path.join(src, "_clients"))
    nice = load_nicenames(os.path.join(src, "_data", "nicenames.yml"))

    features = {}
    for slug, d in raw.items():
        rec = {k: v for k, v in d.items() if not k.startswith("_")}
        rec.update({
            "slug": slug, "title": d.get("title", slug), "description": d.get("description") or "",
            "category": (d.get("category") or "").strip(), "keywords": as_list(d.get("keywords")),
            "tags": as_list(d.get("tags")), "last_test_date": d.get("last_test_date", ""),
            "test_url": d.get("test_url", ""), "test_results_url": d.get("test_results_url") or d.get("test_url_result") or "",
            "url": f"https://www.caniemail.com/features/{slug}/", "notes": d.get("notes") or "",
            "notes_by_num": d.get("notes_by_num") or {}, "links": d.get("links") or {},
            "stats": d.get("stats") or {}, "body": d.get("_body", ""),
        })
        features[slug] = rec

    clients = {"families": {slug: {"name": nice["family"].get(slug, slug), "platforms": as_list(d.get("platforms")),
                                   "display_order": int(d.get("display_order", 99) or 99)}
                            for slug, d in clients_raw.items()},
               "nicenames": nice}
    for feat in features.values():
        for fam, plats in feat["stats"].items():
            entry = clients["families"].setdefault(fam, {"name": nice["family"].get(fam, fam), "platforms": [], "display_order": 99})
            for p in plats:
                if p not in entry["platforms"]:
                    entry["platforms"].append(p)

    data = os.path.join(SKILL, "data")
    os.makedirs(data, exist_ok=True)
    with open(os.path.join(data, "features.json"), "w", encoding="utf-8", newline="") as f:
        json.dump(sorted_features(features), f, ensure_ascii=False, indent=0)
    with open(os.path.join(data, "clients.json"), "w", encoding="utf-8", newline="") as f:
        json.dump(clients, f, ensure_ascii=False, indent=1, sort_keys=True)

    tests_src, tests_dst = os.path.join(src, "tests"), os.path.join(data, "caniemail-tests")
    if os.path.isdir(tests_src):
        shutil.rmtree(tests_dst, ignore_errors=True)
        os.makedirs(tests_dst)
        for name in os.listdir(tests_src):
            if name.endswith(".html"):
                shutil.copy2(os.path.join(tests_src, name), tests_dst)

    bugs_path = os.path.join(data, "email-bugs.json")
    if not no_bugs:
        try:
            bugs = fetch_email_bugs()
            with open(bugs_path, "w", encoding="utf-8", newline="") as f:
                json.dump(bugs, f, ensure_ascii=False, indent=0)
        except Exception as e:  # noqa: BLE001
            print(f"warning: could not fetch email-bugs ({e}); keeping existing file", file=sys.stderr)

    commit = ""
    try:
        commit = subprocess.run(["git", "-C", src, "log", "-1", "--format=%H %cs"], capture_output=True, text=True,
                                encoding="utf-8").stdout.strip()
    except Exception:  # noqa: BLE001
        pass
    with open(os.path.join(data, "SOURCE.json"), "w", encoding="utf-8", newline="") as f:
        json.dump({"caniemail_repo": "https://github.com/hteumeuleu/caniemail", "caniemail_commit": commit,
                   "email_bugs_repo": "https://github.com/hteumeuleu/email-bugs",
                   "built": datetime.date.today().isoformat(), "features": len(features)}, f, indent=1)

    # ---- generated references
    import _core as core
    core._cache.clear()
    core._INDEX = None
    import caniemail
    refs = os.path.join(SKILL, "references")
    os.makedirs(os.path.join(refs, "clients"), exist_ok=True)
    with open(os.path.join(refs, "support-tiers.md"), "w", encoding="utf-8", newline="") as f:
        f.write(caniemail.render_tiers_markdown())
    guides = core._load("client-guides.json")
    bugs = core.email_bugs()
    covered = set()
    for key, fams in GUIDE_FAMILIES.items():
        covered |= set(fams)
        with open(os.path.join(refs, "clients", f"{key}.md"), "w", encoding="utf-8", newline="") as f:
            f.write(render_client_md(core, key, fams, guides, bugs))
    regional = sorted({fam for fam, _ in core.all_client_pairs()} - covered)
    with open(os.path.join(refs, "clients", "regional-and-others.md"), "w", encoding="utf-8", newline="") as f:
        f.write(render_client_md(core, "_regional", regional, guides, bugs))

    posts = os.path.join(src, "_posts")
    if os.path.isdir(posts):
        lines = ["# caniemail.com news (generated index)", "",
                 "Change log of the caniemail data: new features, clients and notable support changes.", ""]
        for name in sorted(os.listdir(posts), reverse=True):
            if not name.endswith(".md"):
                continue
            with open(os.path.join(posts, name), encoding="utf-8") as fh:
                txt = fh.read()
            t = re.search(r'^title:\s*"?(.*?)"?\s*$', txt, re.M)
            m = re.match(r"(\d{4})-(\d{2})-(\d{2})-(.*)\.md$", name)
            if m:
                url = f"https://www.caniemail.com/news/{m.group(1)}-{m.group(2)}-{m.group(3)}-{m.group(4)}/"
                lines.append(f"- {m.group(1)}-{m.group(2)}-{m.group(3)} [{t.group(1) if t else m.group(4)}]({url})")
        with open(os.path.join(refs, "caniemail-news.md"), "w", encoding="utf-8", newline="") as f:
            f.write("\n".join(lines) + "\n")
    print(f"wrote {len(features)} features, {len(clients['families'])} client families, "
          f"{len(bugs)} email-bugs, client guides for {len(GUIDE_FAMILIES) + 1} groups")


if __name__ == "__main__":
    main()
