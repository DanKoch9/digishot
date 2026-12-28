"""Generate immutable email attachments from the public terms. Run with uv run --with reportlab scripts/terms_pdf.py."""

import re
from io import BytesIO
from pathlib import Path
from subprocess import check_output

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, PageBreak, Paragraph, SimpleDocTemplate

public = Path(__file__).resolve().parents[1] / "public"
html = (public / "terms.html").read_text()
for face, style in [("Body", "Regular"), ("Bold", "Bold"), ("Italic", "Italic")]:
    path = check_output(["fc-match", "-f", "%{file}", f"Liberation Sans:style={style}"], text=True)
    pdfmetrics.registerFont(TTFont(face, path))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Bold", italic="Italic", boldItalic="Bold")
ink, green = HexColor("#192b22"), HexColor("#415d44")
body = ParagraphStyle("body", fontName="Body", fontSize=10.5, leading=14.5, spaceAfter=8, textColor=ink)
styles = {
    "p": body,
    "li": ParagraphStyle("item", parent=body, leftIndent=16, bulletIndent=2, spaceAfter=6),
    "h1": ParagraphStyle("title", parent=body, fontName="Bold", fontSize=23, leading=29),
    "h2": ParagraphStyle("heading", parent=body, fontName="Bold", fontSize=13, leading=17,
                         spaceBefore=9, textColor=green, keepWithNext=True),
}


def frame(canvas, doc):
    canvas.setFillColor(green)
    canvas.setFont("Bold", 10)
    canvas.drawString(48, 804, "DigiShot")
    canvas.setFont("Body", 9)
    canvas.drawRightString(A4[0] - 48, 804, "trydigishot.com")
    canvas.setStrokeColor(HexColor("#ccd6cb"))
    canvas.line(48, 794, A4[0] - 48, 794)
    canvas.drawString(48, 32, f"Shortcat, s.r.o.   /   {version}")
    canvas.drawRightString(A4[0] - 48, 32, str(doc.page))


for lang in ("cz", "en"):
    article = html.split(f'<article id="terms-{lang}"', 1)[1].split("</article>", 1)[0]
    version = re.search(r'<time datetime="([0-9-]+)"', article)[1]
    path = public / "terms" / f"{version}-{lang}.pdf"
    path.parent.mkdir(exist_ok=True)
    story = []
    form = False
    for tag, attrs, content in re.findall(r"<(h1|h2|p|li)\b([^>]*)>(.*?)</\1>", article, re.S):
        if "privacy-eyebrow" in attrs:
            continue
        if "form-" in attrs:
            form = True
            story.append(PageBreak())
        text = re.sub(r"</?(?:time|code)\b[^>]*>", "", content).replace("<br>", "<br/>")
        text = text.replace(' rel="noreferrer"', '').replace('href="/', 'href="https://trydigishot.com/')
        story.append(Paragraph(text, styles[tag], bulletText="•" if tag == "li" else None))
        if form and tag == "li":
            story.append(HRFlowable(width="100%", spaceBefore=28, spaceAfter=12, color=HexColor("#ccd6cb")))
    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=42, rightMargin=42, topMargin=60,
                            bottomMargin=50, title="DigiShot / " + version, author="Shortcat, s.r.o.", invariant=1)
    doc.build(story, onFirstPage=frame, onLaterPages=frame)
    if path.exists() and path.read_bytes() != buffer.getvalue():
        raise ValueError(f"{path} already exists. Publish changed terms with a new effective date.")
    path.write_bytes(buffer.getvalue())
