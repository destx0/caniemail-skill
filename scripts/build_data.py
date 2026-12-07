#!/usr/bin/env python3
"""Rebuild the skill's data files from a checkout of github.com/hteumeuleu/caniemail.

Usage:
    git clone --depth 1 https://github.com/hteumeuleu/caniemail /tmp/caniemail-src
    python3 scripts/build_data.py /tmp/caniemail-src

Writes:
    data/features.json        every feature (_features/*.md) with full support stats
    data/clients.json         email clients, platforms and display names
    references/support-tiers.md   generated "use / fallback / avoid" overview

Stdlib only. The repo's front matter is YAML in "flow" style with tabs, bare keys
and trailing commas, so it is normalised into JSON rather than parsed with a YAML lib.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(HERE)
sys.path.insert(0, HERE)


def split_front_matter(text):
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", text, re.S)
    if not m:
        raise ValueError("no front matter")
    return m.group(1), m.group(2).strip()


def flow_to_json(src):
    """Convert a YAML flow mapping (as used in caniemail) to a Python object."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == '"':  # copy a double-quoted string verbatim (JSON-compatible escapes)
            j = i + 1
            while j < n and src[j] != '"':
                j += 2 if src[j] == "\\" else 1
            out.append(src[i:j + 1])
            i = j + 1
        elif c == "'":  # single-quoted YAML string -> JSON string
            j = i + 1
            buf = []
            while j < n:
                if src[j] == "'" and j + 1 < n and src[j + 1] == "'":
                    buf.append("'"); j += 2; continue
                if src[j] == "'":
                    break
                buf.append(src[j]); j += 1
            out.append(json.dumps("".join(buf)))
            i = j + 1
        elif re.match(r"[A-Za-z0-9_.\-]", c):  # bare scalar (key or value)
            j = i
            while j < n and re.match(r"[A-Za-z0-9_.\- #]", src[j]) and src[j] not in ":,}]":
                j += 1
            out.append(json.dumps(src[i:j].strip()))
            i = j
        else:
            out.append(c)
            i += 1
    js = "".join(out)
    js = re.sub(r",(\s*[}\]])", r"\1", js)  # trailing commas
    return json.loads(js)


def scalar(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        return json.loads(v) if v[0] == '"' else v[1:-1].replace("''", "'")
    return v


def parse_front_matter(fm):
    """Split into top-level keys; values may span lines (flow mappings)."""
    data, key, buf = {}, None, []

    def flush():
        if key is None:
            return
        raw = "\n".join(buf).strip()
        if raw.startswith("{") or raw.startswith("["):
            data[key] = flow_to_json(raw)
        else:
            data[key] = scalar(raw)

    depth = 0
    for line in fm.splitlines():
        m = re.match(r"^([\"']?)([A-Za-z_][\w-]*)\1:[ \t]*(.*)$", line)
        if m and depth == 0:
            flush()
            key, buf = m.group(2), [m.group(3)]
        else:
            buf.append(line)
        # brace depth, ignoring braces inside quoted strings
        depth += sum(1 if ch in "{[" else -1 if ch in "}]" else 0
                     for ch in re.sub(r'"(\\.|[^"\\])*"', "", line))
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


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = sys.argv[1]
    raw = load_dir(os.path.join(src, "_features"))
    clients_raw = load_dir(os.path.join(src, "_clients"))
    nice = load_nicenames(os.path.join(src, "_data", "nicenames.yml"))

    features = {}
    for slug, d in raw.items():
        kw = d.get("keywords") or ""
        features[slug] = {
            "slug": slug,
            "title": d.get("title", slug),
            "description": d.get("description", ""),
            "category": (d.get("category") or "").strip(),
            "keywords": [k.strip() for k in kw.split(",") if k.strip()] if isinstance(kw, str) else kw,
            "last_test_date": d.get("last_test_date", ""),
            "test_url": d.get("test_url", ""),
            "url": f"https://www.caniemail.com/features/{slug}/",
            "notes": d.get("notes", ""),
            "notes_by_num": d.get("notes_by_num") or {},
            "links": d.get("links") or {},
            "stats": d.get("stats") or {},
            "body": d.get("_body", ""),
        }

    clients = {
        "families": {
            slug: {
                "name": nice["family"].get(slug, slug),
                "platforms": d.get("platforms", []),
                "display_order": int(d.get("display_order", 99) or 99),
            }
            for slug, d in clients_raw.items()
        },
        "nicenames": nice,
    }
    for fam in {f for feat in features.values() for f in feat["stats"]}:
        clients["families"].setdefault(fam, {"name": nice["family"].get(fam, fam), "platforms": [], "display_order": 99})

    os.makedirs(os.path.join(SKILL, "data"), exist_ok=True)
    with open(os.path.join(SKILL, "data", "features.json"), "w", encoding="utf-8") as f:
        json.dump(features, f, ensure_ascii=False, indent=0, sort_keys=True)
    with open(os.path.join(SKILL, "data", "clients.json"), "w", encoding="utf-8") as f:
        json.dump(clients, f, ensure_ascii=False, indent=1, sort_keys=True)

    import caniemail  # noqa: E402  (reload with fresh data)
    caniemail.FEATURES, caniemail.CLIENTS = features, clients
    with open(os.path.join(SKILL, "references", "support-tiers.md"), "w", encoding="utf-8") as f:
        f.write(caniemail.render_tiers_markdown())
    print(f"wrote {len(features)} features, {len(clients['families'])} client families")


if __name__ == "__main__":
    main()
