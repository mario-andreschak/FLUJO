#!/usr/bin/env python3
"""Check the current GitHub Pages experience without network calls or dependencies.

The preserved /short/ film is excluded from page quality checks; its links and
narration assets must still resolve. Browser QA remains necessary for readability,
layout, interactions, and the guided walkthrough. Another copy of the repository is
checked when its folder is given as the first argument.
"""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit
import json
import re
import sys

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parents[1]).resolve()
SITE = ROOT / "githubpages"
issues = []
references = 0

class Page(HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.ids = set()
        self.links = []
        self.lang = None
        self.title = False
        self.description = False
        self.canonical = None
        self.feed(path.read_text(encoding="utf-8-sig"))

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        marker = attrs.get("id") or (attrs.get("name") if tag == "a" else None)
        if marker:
            if marker in self.ids:
                issues.append(f"{self.path.relative_to(ROOT)}: duplicate anchor #{marker}")
            self.ids.add(marker)
        if tag == "html":
            self.lang = attrs.get("lang")
        if tag == "title":
            self.title = True
        if tag == "meta" and attrs.get("name") == "description":
            self.description = bool(attrs.get("content", "").strip())
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical = attrs.get("href")
        if tag == "img" and "alt" not in attrs:
            issues.append(f"{self.path.relative_to(ROOT)}:{self.getpos()[0]}: image lacks alt")
        for attr in ("href", "src", "poster"):
            if attrs.get(attr) and tag != "base":
                self.links.append((attrs[attr], self.getpos()[0], attr == "href"))
        if attrs.get("srcset"):
            for candidate in attrs["srcset"].split(","):
                if candidate.strip():
                    self.links.append((candidate.strip().split()[0], self.getpos()[0], False))

pages = {}
def page(path):
    if path not in pages:
        pages[path] = Page(path)
    return pages[path]

def check_reference(origin, href, line=0, check_fragment=False):
    global references
    address = urlsplit(href)
    if address.scheme or address.netloc:
        return
    references += 1
    decoded = unquote(address.path)
    target = ((SITE / decoded.lstrip("/")) if decoded.startswith("/")
              else origin.parent / decoded) if decoded else origin
    target = target.resolve()
    label = f"{origin.relative_to(ROOT)}:{line}"
    if not target.is_relative_to(SITE.resolve()):
        issues.append(f"{label}: link leaves published site: {href}")
        return
    if target.is_dir():
        target = target / "index.html"
    if not target.is_file():
        issues.append(f"{label}: missing local target: {href}")
        return
    if check_fragment and address.fragment and target.suffix == ".html":
        fragment = unquote(address.fragment)
        if fragment not in page(target).ids:
            issues.append(f"{label}: missing anchor: {href}")

current = sorted(
    p for p in SITE.rglob("*.html")
    if "short" not in p.relative_to(SITE).parts and p.name != "short.html"
)
for path in current:
    doc = page(path)
    label = str(path.relative_to(ROOT))
    if not doc.lang:
        issues.append(f"{label}: missing document language")
    if not doc.title or not doc.description:
        issues.append(f"{label}: missing title or description")
    if not doc.canonical:
        issues.append(f"{label}: missing canonical URL")
    for href, line, fragment in doc.links:
        check_reference(path, href, line, fragment)

for path in SITE.rglob("*.html"):
    if path not in current:
        for href, line, fragment in page(path).links:
            check_reference(path, href, line, fragment)

for path in SITE.rglob("*.css"):
    css = path.read_text(encoding="utf-8-sig")
    # Embedded SVG data URLs can contain their own url(#fragment) expressions.
    css = re.sub(r"url\(\s*([\"'])data:.*?\1\s*\)", "", css, flags=re.S)
    for match in re.finditer(r"url\(\s*[\"']?([^\"')]+)[\"']?\s*\)", css):
        check_reference(path, match.group(1).strip())

# Film clips and narration are loaded by scripts rather than HTML elements.
for capture_map in (SITE / "film/captures.js", SITE / "short/film-content.js", SITE / "short/app.js"):
    if capture_map.is_file():
        for match in re.finditer(r"\b(?:src|mobileSrc|source)['\"]?\s*:\s*['\"]([^'\"]+)['\"]", capture_map.read_text(encoding="utf-8-sig")):
            check_reference(capture_map, match.group(1))

# Every page in the shared look stands in one frame and names only classes the look knows.
example = SITE / "features/index.html"
look = (SITE / "assets/site.css").read_text(encoding="utf-8-sig")
known_classes = set(re.findall(r"\.([A-Za-z_][\w-]*)", look))
known_classes |= set(re.findall(r"[\w-]+", (SITE / "assets/site.js").read_text(encoding="utf-8-sig")))

def frame(html, tag):
    found = re.search(rf'<{tag} class="site-{tag}">.*?</{tag}>', html, re.S)
    return re.sub(r'\s+aria-current="[^"]*"', "", found.group(0)).split() if found else None

for path in current:
    html = path.read_text(encoding="utf-8-sig")
    if "/assets/site.css" not in html:
        continue
    label = path.relative_to(ROOT).as_posix()
    for tag in ("header", "footer"):
        if frame(html, tag) != frame(example.read_text(encoding="utf-8-sig"), tag):
            issues.append(f"{label}: copy the site-{tag} from {example.relative_to(ROOT).as_posix()}")
    used_classes = {name for names in re.findall(r'class="([^"]*)"', html) for name in names.split()}
    for name in sorted(used_classes - known_classes):
        issues.append(f'{label}: class "{name}" is not in githubpages/assets/site.css')

# Whoever comes to install FLUJO finds every download the guides offer, and no other.
DOWNLOAD = re.compile(r"/releases/latest/download/([\w.-]+)")
guides = [ROOT / "docs/start-here" / name for name in ("desktop.md", "windows.md")]
offered = {name for guide in guides for name in DOWNLOAD.findall(guide.read_text(encoding="utf-8-sig"))}
for name in ("index.html", "start/index.html"):
    linked = set(DOWNLOAD.findall((SITE / name).read_text(encoding="utf-8-sig")))
    for missing in sorted(offered - linked):
        issues.append(f"githubpages/{name}: no link to the download {missing}")
    for unknown in sorted(linked - offered):
        issues.append(f"githubpages/{name}: links the download {unknown}, which docs/start-here does not offer")

version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
readme = (ROOT / "README.md").read_text(encoding="utf-8-sig")
home = (SITE / "index.html").read_text(encoding="utf-8-sig")
if f"badge/version-{version}-green" not in readme:
    issues.append("README.md: release version badge contract is missing or stale")
if f'<span id="app-version">v{version}</span>' not in home:
    issues.append("githubpages/index.html: release version span contract is missing or stale")

print(json.dumps({
    "pages": len(current), "localReferences": references,
    "scope": "Current pages, local anchors/assets, CSS URLs, film capture assets and release-version contracts. No remote-link or visual claims.",
    "errors": issues,
}, indent=2))
sys.exit(1 if issues else 0)
