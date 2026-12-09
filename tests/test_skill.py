"""Regression tests for the caniemail skill scripts. Run: python3 -m unittest discover -s tests"""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(HERE)
SCRIPTS = os.path.join(SKILL, "scripts")
FIX = os.path.join(HERE, "fixtures")
sys.path.insert(0, SCRIPTS)

import _core as core  # noqa: E402
from _analyze import analyze  # noqa: E402
import autofix  # noqa: E402

ALL = core.resolve_clients("all")


def read(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as f:
        return f.read()


def ids(rep, sev=None):
    return {i["id"] for i in rep["issues"] if sev is None or i["severity"] == sev}


def lint_html(html, clients="all"):
    return analyze(html, core.resolve_clients(clients))


def run(script, *args):
    return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, script), *args], capture_output=True, text=True,
                          encoding="utf-8")


class Data(unittest.TestCase):
    def test_features_loaded(self):
        f = core.features()
        self.assertGreaterEqual(len(f), 300)
        for slug in ("css-display-flex", "html-video", "css-at-media-prefers-color-scheme"):
            self.assertIn(slug, f)
            self.assertTrue(f[slug]["stats"])
        self.assertTrue(any(x.get("test_results_url") for x in f.values()))

    def test_bugs_and_guides(self):
        self.assertGreater(len(core.email_bugs()), 50)
        self.assertIn("gmail", core._load("client-guides.json"))

    def test_aliases(self):
        self.assertEqual({f for f, _ in core.resolve_clients("gmail")}, {"gmail"})
        self.assertEqual(set(core.resolve_clients("outlook-windows")), {("outlook", "windows"), ("outlook", "windows-mail")})
        self.assertIn(("outlook", "outlook-com"), core.resolve_clients("new-outlook"))

    def test_latest_is_upstream_newest(self):
        # build_data keeps upstream (chronological) version order; sorting would put "6.1" after "12.2".
        self.assertEqual(core.latest(core.features()["css-max-width"], "apple-mail", "ios")[0], "12.2")
        self.assertEqual(core.latest(core.features()["css-variables"], "outlook", "macos")[:2], ("16.80", "n"))

    def test_resolve_feature(self):
        for name, slug in (("gap", "css-gap"), ("display:flex", "css-display-flex"), ("<video>", "html-video"),
                           ("@media", "css-at-media"), (":hover", "css-pseudo-class-hover"), ("dark mode", "css-at-media-prefers-color-scheme")):
            self.assertEqual(core.resolve_feature(name), slug, name)


class Lint(unittest.TestCase):
    def test_good_email_passes(self):
        rep = lint_html(read("good.html"))
        self.assertEqual(rep["summary"]["errors"], 0, [i["id"] for i in rep["issues"] if i["severity"] == "error"])

    def test_bad_email_errors(self):
        rep = lint_html(read("bad.html"))
        errs = ids(rep, "error")
        for want in ("css-variables", "html-video", "html-svg", "relative-url", "css-position", "css-unit-rem"):
            self.assertIn(want, errs)
        self.assertIn("gmail-non-google-accounts", ids(rep))

    def test_whitespace_rgb_is_collateral_in_gmail(self):
        rep = lint_html('<html><head><style>.a{color:rgb(0 0 0 / 50%)}</style></head><body><p class="a">x</p></body></html>', "gmail")
        issue = [i for i in rep["issues"] if i["id"] == "css-rgb"][0]
        self.assertEqual(issue["severity"], "error")
        self.assertTrue(issue["clients"]["collateral"])

    def test_comma_rgb_not_collateral(self):
        rep = lint_html('<p style="color:rgb(0,0,0)">x</p>', "gmail")
        self.assertFalse([i for i in rep["issues"] if i["id"] == "css-rgb" and i["clients"]["collateral"]])

    def test_scoped_note_padding(self):
        bad = lint_html('<table><tr><td><a href="https://x.y" style="padding:10px">x</a></td></tr></table>', "outlook-windows")
        good = lint_html('<table><tr><td style="padding:10px"><a href="https://x.y">x</a></td></tr></table>', "outlook-windows")
        self.assertIn("css-padding", ids(bad, "error"))
        self.assertNotIn("css-padding", ids(good, "error"))

    def test_media_query_rules_not_graded_for_outlook(self):
        rep = lint_html('<html><head><style>@media (max-width:600px){ .c { width:100% !important; } }</style></head>'
                        '<body><table><tr><td class="c">x</td></tr></table></body></html>', "outlook-windows")
        self.assertNotIn("css-width", ids(rep, "error"))

    def test_author_fallback_downgrades(self):
        rep = lint_html('<table><tr><td style="background-color:#7f7f7f; background-color:rgba(0,0,0,0.5)">x</td></tr></table>', "outlook-windows")
        self.assertNotIn("css-rgba", ids(rep, "error"))

    def test_vml_covers_background_image(self):
        html = ('<html xmlns:v="urn:schemas-microsoft-com:vml"><body><table><tr><td bgcolor="#123456" style="background-image:url(\'https://x.y/a.jpg\')">'
                '<!--[if gte mso 9]><v:rect fill="true"><v:fill type="frame" src="https://x.y/a.jpg"/></v:rect><![endif]-->x</td></tr></table></body></html>')
        rep = lint_html(html, "outlook-windows")
        self.assertNotIn("css-background-image", ids(rep, "error"))

    def test_gmail_clipping(self):
        rep = lint_html("<html><body>" + "<p>x</p>" * 15000 + "</body></html>", "gmail")
        self.assertIn("gmail-clipping", ids(rep, "error"))

    def test_inline_ignore(self):
        rep = lint_html('<!-- caniemail-ignore: html-video --><video src="https://x.y/v.mp4"></video>')
        self.assertNotIn("html-video", ids(rep))

    def test_cli_exit_codes_and_json(self):
        r = run("lint.py", os.path.join(FIX, "good.html"))
        self.assertEqual(r.returncode, 0, r.stdout[-500:])
        r = run("lint.py", os.path.join(FIX, "bad.html"), "--json")
        self.assertEqual(r.returncode, 1)
        data = json.loads(r.stdout)
        self.assertGreater(data["summary"]["errors"], 0)
        self.assertTrue(all("severity" in i and "id" in i for i in data["issues"]))


class Diagnose(unittest.TestCase):
    def test_only_target_client(self):
        r = run("diagnose.py", os.path.join(FIX, "bad.html"), "--client", "gmail", "--json")
        data = json.loads(r.stdout)
        for i in data["breaks"] + data["differs"]:
            for k in i["client_keys"]:
                self.assertTrue(k.startswith("gmail/"), (i["id"], k))
        self.assertTrue(data["checklist"])

    def test_briefing_without_file(self):
        r = run("diagnose.py", "--client", "yahoo")
        self.assertEqual(r.returncode, 0)
        self.assertIn("checklist", r.stdout.lower())


class AutoFix(unittest.TestCase):
    def fix(self, html, steps=None):
        return autofix.Fixer(html, steps or list(autofix.ALL_STEPS)).run()

    def test_colors(self):
        out = self.fix('<p style="color:rgb(0 128 0); background-color:rgba(0 0 0 / 50%)">x</p>', ["colors"])
        self.assertIn("color:#008000", out)
        self.assertIn("background-color:#808080", out)
        self.assertIn("rgba(0,0,0,0.5)", out)
        self.assertNotRegex(out, r"rgba?\(\d+ ")

    def test_modern_colors(self):
        out = self.fix('<p style="color:oklch(62.8% 0.2577 29.23)">x</p>', ["colors"])
        self.assertIn("#ff0000", out)
        out = self.fix('<p style="color:hsl(120, 100%, 25%)">x</p>', ["colors"])
        self.assertIn("#008000", out)

    def test_units_vars_calc(self):
        html = '<html><head><style>:root{--gap:2rem}</style></head><body><div style="padding:var(--gap); width:calc(100px + 20px)">x</div></body></html>'
        out = self.fix(html, ["units", "vars", "calc"])
        self.assertIn("padding:32px", out)
        self.assertIn("width:120px", out)
        self.assertNotIn("--gap", out)

    def test_inline(self):
        html = ('<html><head><style>.btn{color:#fff} td .x{font-weight:bold} a:hover{color:red}'
                '@media (max-width:600px){.btn{color:#000}}</style></head>'
                '<body><table><tr><td><a class="btn" href="https://x.y" style="font-size:14px">b</a><span class="x">s</span></td></tr></table></body></html>')
        out = self.fix(html, ["inline"])
        self.assertRegex(out, r'<a class="btn"[^>]*style="color:#fff; font-size:14px"')
        self.assertIn('style="font-weight:bold"', out)
        self.assertIn("a:hover", out)          # pseudo stays in <style>
        self.assertIn("@media", out)           # media stays
        self.assertNotIn(".btn{color:#fff}", out)

    def test_head_and_images(self):
        html = '<html><head><title>t</title></head><body><img src="https://x.y/a.png" style="width:300px" alt=""><p style="display:none">h</p></body></html>'
        out = self.fix(html)
        self.assertIn('charset=UTF-8', out)
        self.assertIn('name="viewport"', out)
        self.assertIn("PixelsPerInch", out)
        self.assertIn('xmlns:o=', out)
        self.assertIn('width="300"', out)
        self.assertIn("mso-hide:all", out)

    def test_idempotent(self):
        html = read("bad.html")
        once = self.fix(html)
        twice = self.fix(once)
        self.assertEqual(once, twice)

    def test_preserves_mso_comments(self):
        html = read("bad.html")
        out = self.fix(html)
        self.assertIn("<!--[if mso]><table><tr><td style=\"mso-line-height-rule:exactly\"><![endif]-->", out)

    def test_reduces_errors(self):
        html = read("bad.html")
        before = lint_html(html)["summary"]["errors"] + lint_html(html)["summary"]["warnings"]
        after_rep = lint_html(self.fix(html))
        self.assertLess(after_rep["summary"]["errors"] + after_rep["summary"]["warnings"], before)


class Lookup(unittest.TestCase):
    def test_verdict_cli(self):
        r = run("caniemail.py", "verdict", "gap", "background-color", "--json")
        data = json.loads(r.stdout)
        tiers = {d["slug"]: d["tier"] for d in data}
        self.assertIn(tiers["css-background-color"], ("safe", "partial", "minor"))
        self.assertIn(tiers["css-gap"], ("avoid", "progressive"))

    def test_bugs_cli(self):
        r = run("caniemail.py", "bugs", "important", "--client", "gmail")
        self.assertIn("#13", r.stdout)


if __name__ == "__main__":
    unittest.main()
