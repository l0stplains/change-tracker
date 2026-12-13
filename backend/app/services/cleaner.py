from hashlib import sha256
import json
import re
import unicodedata

from bs4 import BeautifulSoup, Tag

HIDDEN = "script, style, noscript, svg, template, [hidden], [aria-hidden=true]"
HIDDEN_STYLE = re.compile(
    r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s*!important)?\s*(?:;|$)", re.I,
)
BLOCKS = (
    "address, article, aside, blockquote, dd, div, dl, dt, figcaption, h1, h2, h3, h4, "
    "h5, h6, header, footer, li, main, p, pre, section, table, td, th, tr"
)
CHROME = "nav, body > header, body > footer, body > aside, [role=navigation], [role=contentinfo]"
MAIN = "main, [role=main]"
CONSENT_BANNER = re.compile(
    r"(?:(?:cookie|gdpr|privacy)[-_]?(?:consent|banner|notice|popup|dialog)(?:[-_]?(?:banner|notice|dialog))?"
    r"|consent[-_]?(?:banner|notice|dialog)|onetrust-banner-sdk|cybotcookiebotdialog)", re.I,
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


def visible_text(content: str | Tag) -> str:
    if isinstance(content, str):
        soup = visible_document(content)
        content = soup.body or soup
    return normalize_text(content.get_text(" ", strip=True))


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

    body = soup.body or soup
    for element in body.select(CHROME):
        if element.parent is not None and element.name != "main" and element.get("role") != "main":
            element.decompose()

    for element in body.select("div, section, aside, dialog, form"):
        if element.parent is None or element.get("role") == "main":
            continue
        identifiers = [element.get("id", ""), *element.get("class", [])]
        is_banner = any(CONSENT_BANNER.fullmatch(name) for name in identifiers)
        if is_banner and not element.select_one(f"{MAIN}, article, [role=article]"):
            element.decompose()

    body_text = block_text(body)
    for main in body.select(MAIN):
        main_text = block_text(main)
        if len(main_text) >= 150 and len(main_text) * 5 >= len(body_text) * 2:
            return main_text
    return body_text


def clean_non_html(raw: str, content_type: str) -> str:
    subtype = content_type.split(";", 1)[0].lower().partition("/")[2]
    if "json" in subtype:
        try:
            formatted = json.dumps(json.loads(raw), indent=2, sort_keys=True, ensure_ascii=False, allow_nan=False)
            formatted.encode("utf-8")
            return formatted
        except (ValueError, RecursionError):
            pass
    return normalize_text(raw)
