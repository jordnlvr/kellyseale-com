"""Read approved PDF bytes from stdin and report what both parsers see."""
import io
import json
import sys

import pymupdf
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, TextStringObject


class BlockedPdf(Exception):
    pass


def inspect_objects(root):
    blocked = {
        "/AA", "/AcroForm", "/AF", "/EF", "/EmbeddedFiles", "/JavaScript", "/JS",
        "/Metadata", "/OCProperties", "/OC", "/OpenAction", "/RichMedia", "/XFA",
    }
    pending = [root]
    visited = set()
    links = set()
    strings = {"/Title": set(), "/Alt": set(), "/ActualText": set(), "/Contents": set()}
    while pending:
        obj = pending.pop()
        if isinstance(obj, IndirectObject):
            key = (obj.idnum, obj.generation)
            if key in visited:
                continue
            visited.add(key)
            obj = obj.get_object()
        if isinstance(obj, DictionaryObject):
            if blocked.intersection(obj) or obj.get("/Type") == "/EmbeddedFile":
                raise BlockedPdf("active content, attachments, layers or XMP")
            if obj.get("/Type") == "/Annot" and obj.get("/Subtype") != "/Link":
                raise BlockedPdf("unexpected annotation")
            # On a tagged-PDF structure element, /A holds layout attributes, not an action. Still traversed below.
            if "/A" in obj and obj.get("/Type") != "/StructElem":
                action = obj["/A"]
                if not isinstance(action, DictionaryObject) or action.get("/S") not in ("/URI", "/GoTo") or "/Next" in action:
                    raise BlockedPdf("unexpected link action")
            if obj.get("/S") == "/URI":
                target = obj.get("/URI")
                if not isinstance(target, TextStringObject):
                    raise BlockedPdf("unreadable link target")
                links.add(str(target))
            for key in strings.keys() & obj.keys():
                value = obj[key]
                if isinstance(value, TextStringObject):
                    strings[key].add(str(value))
            pending.extend(obj.values())
        elif isinstance(obj, ArrayObject):
            pending.extend(obj)
    return sorted(links), sorted({value for group in strings.values() for value in group})


def inspect(data):
    reader = PdfReader(io.BytesIO(data), strict=True)
    if reader.is_encrypted:
        raise BlockedPdf("encrypted PDF")
    links, objects = inspect_objects(reader.trailer.raw_get("/Root"))
    metadata = dict(reader.metadata or {})
    if any(not isinstance(value, TextStringObject) for value in metadata.values()):
        raise BlockedPdf("unreadable metadata")
    pages_pypdf = []
    for page in reader.pages:
        for annotation in page.get("/Annots", []):
            if annotation.get_object().get("/Subtype") != "/Link":
                raise BlockedPdf("unexpected page annotation")
        pages_pypdf.append(page.extract_text())

    with pymupdf.open(stream=data, filetype="pdf") as pdf:
        if pdf.is_repaired or pdf.is_encrypted or pdf.needs_pass:
            raise BlockedPdf("repaired or encrypted PDF")
        if pdf.embfile_count() or pdf.get_xml_metadata():
            raise BlockedPdf("attachments or XMP")
        if pdf.get_ocgs():
            raise BlockedPdf("optional content layers")
        if pdf.metadata.get("format", "").split(" ", 1)[0] != "PDF":
            raise BlockedPdf("invalid PDF format")
        info_keys = {
            "title": "/Title", "author": "/Author", "subject": "/Subject",
            "keywords": "/Keywords", "creator": "/Creator", "producer": "/Producer",
            "creationDate": "/CreationDate", "modDate": "/ModDate", "trapped": "/Trapped",
        }
        for field, key in info_keys.items():
            if pdf.metadata.get(field) and pdf.metadata[field] != metadata.get(key):
                raise BlockedPdf("PDF metadata differs between extractors")
        pages_mupdf = []
        for page in pdf:
            if page.first_annot or page.first_widget:
                raise BlockedPdf("unexpected page annotation or form")
            pages_mupdf.append(page.get_text())
            for link in page.get_links():
                if link["kind"] == pymupdf.LINK_URI:
                    links.append(link["uri"])
                elif link["kind"] != pymupdf.LINK_GOTO:
                    raise BlockedPdf("unexpected link action")
        objects.extend(row[1] for row in pdf.get_toc())

    return {
        "metadata": metadata,
        "links": links,
        "objects": objects,
        "pages": {"pypdf": pages_pypdf, "PyMuPDF": pages_mupdf},
    }


try:
    # stdout is the structured result. Parser warnings and exceptions never enter release logs.
    print(json.dumps(inspect(sys.stdin.buffer.read())))
except BlockedPdf as error:
    print(json.dumps({"blocked": str(error)}))
except Exception:
    print(json.dumps({"blocked": "PDF parsing or extraction failed"}))
