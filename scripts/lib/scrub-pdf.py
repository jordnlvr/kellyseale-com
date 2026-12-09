"""Strip document metadata from an approved PDF and print the SHA-256 of the result.

    uv run --offline --no-project --with pypdf==7.3.1 python scripts/lib/scrub-pdf.py <in.pdf> <out.pdf>

Removes the Info dictionary (Title, Creator, Producer, dates), XMP, attachments and document-level
actions, and writes no file ID, so the same input always gives the same bytes. Page content is
untouched. build.mjs and sync-facts.mjs still verify the result with both parsers.
"""
import hashlib
import io
import sys

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject

DROP_ROOT_KEYS = ("/Metadata", "/Names", "/OpenAction", "/AA", "/AcroForm", "/Outlines", "/OCProperties")


def scrub(data: bytes) -> bytes:
    reader = PdfReader(io.BytesIO(data), strict=True)
    if reader.is_encrypted:
        raise SystemExit("scrub-pdf: encrypted PDF")
    writer = PdfWriter(clone_from=reader)
    root = writer._root_object
    for key in DROP_ROOT_KEYS:
        root.pop(NameObject(key), None)
    writer.metadata = None  # no /Info at all (pypdf would otherwise stamp its own Producer)
    writer._ID = None
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: scrub-pdf.py <in.pdf> <out.pdf>")
    src, dest = sys.argv[1], sys.argv[2]
    with open(src, "rb") as f:
        result = scrub(f.read())
    check = PdfReader(io.BytesIO(result), strict=True)
    if check.metadata or "/Metadata" in check.trailer["/Root"] or "/ID" in check.trailer:
        raise SystemExit("scrub-pdf: metadata survived the scrub")
    with open(dest, "wb") as f:
        f.write(result)
    print(f"{hashlib.sha256(result).hexdigest()} {len(result)} {len(check.pages)}")


main()
