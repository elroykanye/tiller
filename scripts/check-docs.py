"""Check public Markdown and Pages sources. Dependencies are pinned in docs.yml."""
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path
from urllib.parse import unquote, urlsplit

from bs4 import BeautifulSoup
from markdown_it import MarkdownIt


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
REPO = "https://github.com/elroykanye/tiller/"
PAGES = "https://elroykanye.github.io/tiller/"
MARKDOWN = MarkdownIt("commonmark").enable(["table", "strikethrough"])
# Keep editorial judgments in human review. Flag only a few recurring mistakes.
STYLE = re.compile(
    r"\b(?:teh|recieve|occured|succesfully|seperate|dependancies|enviroment|"
    r"the the|to to|in order to be able to|seamlessly integrates?|game.changing|"
    r"unlock the power of|in today's fast.paced)\b", re.I
)
errors = []


def fail(file, message):
    errors.append(f"{file.relative_to(ROOT)}: {message}")


def read(file):
    source = file.read_text()
    html = MARKDOWN.render(source) if file.suffix == ".md" else source
    doc = BeautifulSoup(html, "html.parser")
    ids = set()
    for element in doc.select("[id]"):
        if element["id"] in ids:
            fail(file, f'duplicate id {element["id"]}')
        ids.add(element["id"])
    if file.suffix == ".md":
        for heading in doc.select("h1,h2,h3,h4,h5,h6"):
            # GitHub drops punctuation and adds a suffix for repeated headings.
            stem = re.sub(r"[^\w -]", "", heading.get_text().lower()).replace(" ", "-")
            slug = stem
            index = 0
            while slug in ids:
                index += 1
                slug = f"{stem}-{index}"
            ids.add(slug)
    return doc, ids


def check_link(file, value, pages):
    if not value.strip():
        fail(file, "empty link")
        return
    for prefix in (REPO + "blob/main/", REPO + "tree/main/"):
        if value.startswith(prefix):
            value, file_base, pages = value[len(prefix):], ROOT, False
            break
    else:
        file_base = file.parent
        if value.startswith(PAGES):
            value, file_base, pages = value[len(PAGES):] or "index.html", SITE, True

    url = urlsplit(value)
    if url.scheme in ("http", "https", "mailto"):
        return  # No third-party requests from CI.
    path = unquote(url.path)
    target = (file_base / path).resolve() if path else file
    if pages and not path and file_base == SITE:
        target = SITE / "index.html"
    if (url.scheme or url.netloc or path.startswith("/")
            or not target.is_relative_to(SITE if pages else ROOT)):
        fail(file, f"invalid target {value}")
        return
    if pages and target.parent == SITE / "screenshots" and target.suffix == ".png":
        target = ROOT / "docs/screenshots" / target.name
    elif pages and target.is_dir():
        target /= "index.html"
    if not target.exists():
        fail(file, f"missing or invalid target {value}")
        return
    anchor = unquote(url.fragment)
    if anchor and not re.fullmatch(r"L\d+(-L\d+)?", anchor):
        if target not in documents or anchor not in documents[target][1]:
            fail(file, f"missing anchor {value}")


def check_example(file, block):
    language = next((token[9:] for token in block.get("class", [])
                     if token.startswith("language-")), "")
    source = block.get_text()
    if not source.strip():
        fail(file, "empty code example")
    try:
        if language in ("bash", "sh", "shell"):
            # Syntax only. Never execute instructions from a pull request.
            shell = "sh" if language == "sh" else "bash"
            result = subprocess.run([shell, "-n"], input=source, text=True,
                                    capture_output=True, timeout=5)
            if result.returncode or result.stderr:
                fail(file, f"{language} example: {result.stderr.strip()}")
            for script in re.findall(r"(?:^|\s)\./scripts/([\w.-]+)", source):
                if not (ROOT / "scripts" / script).is_file():
                    fail(file, f"unknown script ./scripts/{script}")
        elif language == "json":
            json.loads(source)
        elif language == "toml":
            tomllib.loads(source)
    except ValueError as exc:
        fail(file, f"{language} example: {exc}")


files = [file for file in ROOT.glob("*.md") if file.name != "AGENTS.md"]
files.extend((ROOT / "docs").rglob("*.md"))
files.extend(SITE.rglob("*.html"))
documents = {file: read(file) for file in sorted(files)}
for file, (doc, _) in documents.items():
    pages = file.is_relative_to(SITE)
    if len(doc.select("h1")) != 1:
        fail(file, "expected one main heading")
    for link in doc.select("a[href],link[rel~=stylesheet],link[rel~=icon]"):
        check_link(file, link.get("href", ""), pages)
    for image in doc.select("img"):
        src = image.get("src", "")
        check_link(file, src, pages)
        if "alt" not in image.attrs or ("screenshots/" in src and not image["alt"].strip()):
            fail(file, f"missing alternative text for {src}")
    for block in doc.select("pre > code"):
        check_example(file, block)
    for node in doc.select("pre,script,style"):
        node.decompose()
    for node in doc.select("code"):
        node.decompose()
    for match in STYLE.finditer(doc.get_text(" ", strip=True)):
        fail(file, f"check spelling or phrasing: {match.group()!r}")

print(f"Checked {len(documents)} documents, {len(errors)} problems")
if errors:
    sys.exit("\n".join(errors))
