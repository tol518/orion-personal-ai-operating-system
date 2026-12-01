"""Edit existing text slots in a CV; the template and all unchanged content come from the upload."""
import base64
import io
from pathlib import Path
import json
import re
import sys
import zipfile
from xml.sax.saxutils import escape, unescape


def docx(data, edits):
    source = zipfile.ZipFile(io.BytesIO(data))
    if sum(part.file_size for part in source.infolist()) > 40_000_000:
        raise ValueError("The Word document is too large to edit.")
    xml = source.read("word/document.xml").decode("utf-8")
    slots = []
    # Keep the XML byte-for-byte outside the edited text nodes. Linked runs and field
    # instructions are excluded so a new project cannot inherit another project's URL.
    pattern = r'<w:hyperlink\b[^>]*>[\s\S]*?</w:hyperlink>|(<w:t(?:\s[^>]*)?>)([^<]*)(</w:t>)'

    def replace(match):
        if not match[1]:
            return match[0]
        text = unescape(match[2], {"&quot;": '"', "&apos;": "'"})
        if not text.strip():
            return match[0]
        key = str(len(slots))
        slots.append({"id": key, "text": text})
        if key not in edits:
            return match[0]
        if len(edits[key]) > len(text):
            raise ValueError("Shorten the replacement for slot " + key)
        return match[1] + escape(edits[key]) + match[3]

    xml = re.sub(pattern, replace, xml)
    if not edits:
        return slots, None
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as dest:
        for info in source.infolist():
            dest.writestr(info, xml.encode() if info.filename == "word/document.xml" else source.read(info))
    return slots, output.getvalue()


def typeface_key(name):
    return re.sub(r"[^a-z0-9]", "", name.split("+")[-1].lower()).removesuffix("regular")


def installed_typeface(fitz, name, original, text):
    # A subset may omit letters needed by a replacement. Use the installed
    # typeface only if its identity and original glyph advances agree.
    normalized = typeface_key(name)
    for path in Path("/System/Library/Fonts/Supplemental").glob("*.ttf"):
        if typeface_key(path.stem) != normalized:
            continue
        data = path.read_bytes()
        candidate = fitz.Font(fontbuffer=data)
        if candidate.name == original.name and all(
            abs(candidate.glyph_advance(ord(c)) - original.glyph_advance(ord(c))) < 0.001
            for c in set(text)
        ):
            return candidate, data
    return None


def pdf(data, edits):
    try:
        import pymupdf as fitz
    except ImportError:
        raise ValueError("Install the Orion CV layout requirements on the server (see server/hunting/README.md).")
    doc = fitz.open(stream=data, filetype="pdf")
    if doc.needs_pass or len(doc) > 50:
        raise ValueError("Use an unlocked CV with at most 50 pages.")
    slots = []
    for page in doc:
        links = [fitz.Rect(link["from"]) for link in page.get_links()]
        fonts = {}
        for xref, _, _, name, _, *_ in page.get_fonts():
            fonts.setdefault(typeface_key(name), []).append(xref)
        expected_text = []
        pending = []
        for block in page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]:
            for line in block.get("lines", []):
                for span in line["spans"]:
                    box = fitz.Rect(span["bbox"])
                    text = span["text"]
                    expected_text.append((span["origin"], text))
                    if tuple(line["dir"]) != (1, 0) or not text.strip() or any(box.intersects(link) for link in links):
                        continue
                    name = span["font"].split("+")[-1]
                    key = str(len(slots))
                    slots.append({"id": key, "text": text})
                    if key not in edits:
                        continue
                    candidates = fonts.get(typeface_key(name), [])
                    new = edits[key]
                    original = None
                    for xref in dict.fromkeys(candidates):
                        font_data = doc.extract_font(xref)[3]
                        try:
                            font = fitz.Font(fontbuffer=font_data) if font_data else fitz.Font(fontname=name)
                        except Exception:
                            continue
                        if all(font.has_glyph(ord(c)) for c in text):
                            original = (font, xref)
                            if all(font.has_glyph(ord(c)) for c in new):
                                break
                    else:
                        replacement = installed_typeface(fitz, name, original[0], text) if original else None
                        if not replacement or not all(replacement[0].has_glyph(ord(c)) for c in new):
                            raise ValueError("Keep slot " + key + " unchanged or use glyphs from its original font.")
                        font, font_data = replacement
                        # Separate the installed resource from the embedded subset.
                        xref = "Full" + str(original[1])
                    if font.text_length(new, fontsize=span["size"]) > box.width + 0.5:
                        raise ValueError("Shorten the replacement for slot " + key + " to fit its original width.")
                    expected_text[-1] = (span["origin"], new)
                    pending.append((span, new, name, font_data, xref, box))
        for span, _, _, _, _, box in pending:
            # A narrow strip inside the glyphs avoids adjacent lines with overlapping font boxes.
            y = span["origin"][1] - span["size"] * 0.25
            page.add_redact_annot(fitz.Rect(box.x0 + 0.1, y, box.x1 - 0.1, y + 0.1), fill=False, cross_out=False)
        if pending:
            page.apply_redactions(images=0, graphics=0)
        for span, new, name, font_data, xref, _ in pending:
            fontname = "OrionFont" + str(xref) if font_data else name
            if font_data:
                page.insert_font(fontname=fontname, fontbuffer=font_data)
            page.insert_text(span["origin"], new, fontname=fontname,
                             fontsize=span["size"], color=fitz.sRGB_to_pdf(span["color"]))
        if pending:
            # Redaction operates on glyph bounds. Reject a page if it clipped a
            # neighbouring line or if the embedded font failed to encode the edit.
            def signature(origin, text):
                return (round(origin[0], 2), round(origin[1], 2), text)

            actual = [signature(s["origin"], s["text"])
                      for b in page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]
                      for line in b.get("lines", []) for s in line["spans"]]
            if sorted(actual) != sorted(signature(origin, text) for origin, text in expected_text):
                raise ValueError("The edited text could not be verified at its original positions.")
    return slots, doc.tobytes(garbage=4, deflate=True) if edits else None


def main():
    req = json.load(sys.stdin)
    edits = req.get("edits", {})
    slots, output = (docx if req["format"] == "docx" else pdf)(base64.b64decode(req["source"]), edits)
    if set(edits) - {s["id"] for s in slots}:
        raise ValueError("Unknown CV text slot.")
    result = {"slots": slots} if output is None else {"file": base64.b64encode(output).decode()}
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        json.dump({"error": str(error) if isinstance(error, ValueError) else "The uploaded document could not be edited safely."}, sys.stdout)
