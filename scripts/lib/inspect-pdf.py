"""Read approved PDF bytes from stdin and report what both parsers see."""
import io
import json
import sys

import pymupdf
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, TextStringObject


class BlockedPdf(Exception):
    pass


# /A on a tagged-PDF structure element is a layout attribute, not an action, but only on an element
# reached from /Root -> /StructTreeRoot -> /K. A dictionary merely declaring /Type /StructElem proves nothing.
LAYOUT_OWNERS = {"/List", "/Layout", "/Table", "/PrintField"}
ACTION_KEYS = {
    "/S", "/JS", "/JavaScript", "/Launch", "/URI", "/GoTo", "/GoToR", "/SubmitForm",
    "/ImportData", "/Next", "/F",
}
URI_ACTION_KEYS = {"/Type", "/S", "/URI", "/IsMap"}


def resolve(obj):
    return obj.get_object() if isinstance(obj, IndirectObject) else obj


def structure_elements(root, keep):
    """Identities of every element reachable through the real structure tree."""
    tree = resolve(resolve(root).get("/StructTreeRoot"))
    found = set()
    if tree is None:
        return found
    if not isinstance(tree, DictionaryObject):
        raise BlockedPdf("invalid structure tree")
    pending = [tree.get("/K")]
    while pending:
        node = resolve(pending.pop())
        if isinstance(node, ArrayObject):
            pending.extend(node)
        elif isinstance(node, DictionaryObject):
            # Marked-content and object references are leaves, never structure elements.
            if node.get("/Type") in ("/MCR", "/OBJR") or id(node) in found:
                continue
            keep.append(node)
            found.add(id(node))
            pending.append(node.get("/K"))
    return found


def check_layout_attributes(value):
    value = resolve(value)
    entries = value if isinstance(value, ArrayObject) else [value]
    if not entries:
        raise BlockedPdf("unexpected structure attribute")
    for entry in entries:
        entry = resolve(entry)
        if (not isinstance(entry, DictionaryObject) or entry.get("/O") not in LAYOUT_OWNERS
                or ACTION_KEYS.intersection(entry)):
            raise BlockedPdf("unexpected structure attribute")


def page_link_targets(page, keep):
    """Every page annotation must be a /Link whose own /A is a plain URI action. Returns targets and identities."""
    targets, annots = [], set()
    for annotation in resolve(page.get("/Annots")) or []:
        annotation = resolve(annotation)
        if not isinstance(annotation, DictionaryObject) or annotation.get("/Subtype") != "/Link":
            raise BlockedPdf("unexpected page annotation")
        action = resolve(annotation.get("/A"))
        if ("/Dest" in annotation or not isinstance(action, DictionaryObject) or action.get("/S") != "/URI"
                or not URI_ACTION_KEYS.issuperset(action)):
            raise BlockedPdf("unexpected link action")
        target = resolve(action.get("/URI"))
        if not isinstance(target, TextStringObject):
            raise BlockedPdf("unreadable link target")
        targets.append(str(target))
        keep.append(annotation)
        annots.add(id(annotation))
    return targets, annots


def inspect_objects(root, struct_ids, annot_ids):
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
            if "/A" in obj:
                if id(obj) in struct_ids:
                    check_layout_attributes(obj["/A"])
                elif id(obj) not in annot_ids:
                    # Page links were validated directly. Any other /A (spoofed element, outline, stray annotation) is blocked.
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
    keep = []  # holds every identified object so id() values stay unique for the whole walk
    root = reader.trailer.raw_get("/Root")
    struct_ids = structure_elements(root, keep)
    annot_ids, annot_links = set(), []
    for page in reader.pages:
        targets, ids = page_link_targets(page, keep)
        annot_links.extend(targets)
        annot_ids |= ids
    links, objects = inspect_objects(root, struct_ids, annot_ids)
    if not set(annot_links).issubset(links):
        raise BlockedPdf("link targets differ between walks")
    metadata = dict(reader.metadata or {})
    if any(not isinstance(value, TextStringObject) for value in metadata.values()):
        raise BlockedPdf("unreadable metadata")
    pages_pypdf = []
    for page in reader.pages:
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
                if link["kind"] != pymupdf.LINK_URI:
                    raise BlockedPdf("unexpected link action")
                links.append(link["uri"])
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
