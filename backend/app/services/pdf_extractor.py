from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO

from fastapi import UploadFile
from pypdf import PdfReader

from app.core.errors import APIError

MAX_PDF_BYTES = 5 * 1024 * 1024
MAX_PDF_PAGES = 50
MAX_PDF_TEXT_CHARS = 100_000


@dataclass(frozen=True)
class ExtractedPDF:
    filename: str
    sha256: str
    text: str


def extract_pdf(file: UploadFile) -> ExtractedPDF:
    data = file.file.read(MAX_PDF_BYTES + 1)
    if len(data) > MAX_PDF_BYTES:
        raise APIError(413, "pdf_too_large", "PDFs must be at most 5 MiB.")
    if (file.content_type or "").partition(";")[0].strip().lower() != "application/pdf":
        raise APIError(415, "unsupported_media_type", "Upload a PDF with content type application/pdf.")
    if not data.startswith(b"%PDF-"):
        raise APIError(422, "invalid_pdf", "The file does not contain a valid PDF header.")
    try:
        pdf = PdfReader(BytesIO(data))
        if pdf.is_encrypted:
            raise APIError(422, "invalid_pdf", "Encrypted PDFs are unsupported.")
        if len(pdf.pages) > MAX_PDF_PAGES:
            raise APIError(422, "invalid_pdf", f"PDFs must contain at most {MAX_PDF_PAGES} pages.")
        remaining = MAX_PDF_TEXT_CHARS
        parts = []
        for page in pdf.pages:
            part = page.extract_text()[:remaining]
            parts.append(part)
            remaining -= len(part) + 1
            if remaining <= 0:
                break
        text = "\n".join(parts).strip()
    except APIError:
        raise
    except Exception as exc:
        raise APIError(422, "invalid_pdf", "The PDF could not be read.") from exc
    if not text:
        raise APIError(422, "invalid_pdf", "The PDF contains no extractable text.")
    filename = (file.filename or "cv.pdf").replace("\\", "/").rsplit("/", 1)[-1] or "cv.pdf"
    return ExtractedPDF(filename[:255], sha256(data).hexdigest(), text)
