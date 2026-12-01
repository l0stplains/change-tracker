from hashlib import sha256
import re
import unicodedata

from bs4 import BeautifulSoup, Tag
from trafilatura import extract

HIDDEN = "script, style, noscript, svg, template, [hidden], [aria-hidden=true]"
HIDDEN_STYLE = re.compile(
    r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s*!important)?\s*(?:;|$)", re.I,
)
BLOCKS = (
    "address, article, aside, blockquote, dd, div, dl, dt, figcaption, h1, h2, h3, h4, "
    "h5, h6, header, footer, li, main, p, pre, section, table, td, th, tr"
)


def normalize_text(text: str) -> str:
    text = unicodedata.normalize("NFC", text.replace("\x00", ""))
    lines = (" ".join(line.split()) for line in text.splitlines())
    return "\n".join(line for line in lines if line)


def content_hash(text: str) -> str:
    return sha256(text.encode("utf-8")).hexdigest()


def visible_document(html: str) -> BeautifulSoup:
    soup = BeautifulSoup(html, "html.parser")
    for element in [*soup.select(HIDDEN), *soup.find_all(style=HIDDEN_STYLE)]:
        if element.parent is not None:
            element.decompose()
    return soup


def visible_text(html: str) -> str:
    soup = visible_document(html)
    return normalize_text((soup.body or soup).get_text(" ", strip=True))


def block_text(element: Tag) -> str:
    for block in element.select(BLOCKS):
        block.insert_before("\n")
        block.insert_after("\n")
    for line_break in element.select("br"):
        line_break.replace_with("\n")
    return normalize_text(element.get_text())


def clean_content(html: str, css_selector: str | None = None) -> str:
    soup = visible_document(html)
    if css_selector:
        matches = soup.select(css_selector)
        selected = set(map(id, matches))
        return "\n".join(
            block_text(element) for element in matches
            if not any(id(parent) in selected for parent in element.parents)
        ).strip()

    for element in soup.select("nav, body > header, body > footer, body > aside"):
        if element.parent is not None:
            element.decompose()
    readable = extract(str(soup), include_comments=False)
    return normalize_text(readable or "") or block_text(soup.body or soup)
