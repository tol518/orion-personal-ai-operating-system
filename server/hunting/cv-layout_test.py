"""Run with the PDF layout interpreter: python cv-layout_test.py."""
import importlib.util
from pathlib import Path
import unittest

import pymupdf as fitz

spec = importlib.util.spec_from_file_location("layout", Path(__file__).with_name("cv-layout.py"))
layout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(layout)


class LayoutTest(unittest.TestCase):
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
