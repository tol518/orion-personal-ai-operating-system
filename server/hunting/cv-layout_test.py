"""Run with the PDF layout interpreter: python cv-layout_test.py."""
import importlib.util
from pathlib import Path
import unittest

import pymupdf as fitz

spec = importlib.util.spec_from_file_location("layout", Path(__file__).with_name("cv-layout.py"))
layout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(layout)


class LayoutTest(unittest.TestCase):
    @unittest.skipUnless(Path("/System/Library/Fonts/Supplemental/Georgia.ttf").exists(), "macOS Georgia font")
    def test_installed_typeface_requires_matching_identity_and_metrics(self):
        font = fitz.Font(fontfile="/System/Library/Fonts/Supplemental/Georgia.ttf")
        matched, data = layout.installed_typeface(fitz, "Georgia", font, "Transit maps")
        self.assertEqual(matched.name, font.name)
        self.assertTrue(data)
        self.assertIsNone(layout.installed_typeface(fitz, "Georgia", fitz.Font("helv"), "Transit maps"))

    def test_pdf_with_two_resources_for_the_same_typeface(self):
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((40, 70), "Accessible transit mapping system")
        original_font = page.get_fonts()[0][0]
        duplicate = doc.get_new_xref()
        doc.update_object(duplicate, doc.xref_object(original_font))
        resources = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
        doc.xref_set_key(resources, "Font/Other", f"{duplicate} 0 R")
        _, edited = layout.pdf(doc.tobytes(), {"0": "Transit maps"})
        result = fitz.open(stream=edited, filetype="pdf")
        self.assertEqual(result[0].get_text().strip(), "Transit maps")

    def test_pdf_replacement_keeps_page_and_type(self):
        doc = fitz.open()
        page = doc.new_page(width=500, height=700)
        page.insert_text((40, 70), "Portfolio", fontname="hebo", fontsize=17)
        page.insert_text((40, 120), "Built an accessible transit mapping system.", fontsize=12, color=(0.1, 0.2, 0.3))
        original = doc.tobytes()
        _, edited = layout.pdf(original, {"1": "Built Transit Maps."})
        result = fitz.open(stream=edited, filetype="pdf")
        self.assertEqual(result[0].rect, page.rect)
        old, new = [p.get_text("dict")["blocks"] for p in (page, result[0])]
        self.assertEqual(old[0], new[0])
        before = old[1]["lines"][0]["spans"][0]
        after = new[1]["lines"][0]["spans"][0]
        self.assertEqual(after["text"], "Built Transit Maps.")
        for key in ("origin", "size", "font", "color"):
            self.assertEqual(after[key], before[key])
        with self.assertRaisesRegex(ValueError, "width"):
            layout.pdf(original, {"1": "Too much text " * 40})


if __name__ == "__main__":
    unittest.main()
