"""Приватный экспорт в памяти. Текст в XLSX всегда записывается как строка."""
import io
import os
import re
import zipfile
from xml.sax.saxutils import escape

from PIL import Image, ImageDraw, ImageFont

SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"


def _clean(value):
    return re.sub(r'[\x00-\x1f\ufffe\uffff]', ' ', str(value))


def _xlsx(rows):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
          <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
          </Types>""")
        for path, kind, target in (("_rels/.rels", "officeDocument", "xl/workbook.xml"),
                                   ("xl/_rels/workbook.xml.rels", "worksheet", "worksheets/sheet1.xml")):
            z.writestr(path, f'<Relationships xmlns="{PACKAGE}"><Relationship Id="r1" '
                             f'Type="{REL}/{kind}" Target="{target}"/></Relationships>')
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{SHEET}" xmlns:r="{REL}">'
                   '<sheets><sheet name="UrTruck" sheetId="1" r:id="r1"/></sheets></workbook>')
        data = [f'<worksheet xmlns="{SHEET}"><cols><col min="1" max="5" width="24" customWidth="1"/>'
                '<col min="6" max="6" width="60" customWidth="1"/></cols><sheetData>']
        for row in rows:
            data.append("<row>")
            for v in row:
                if isinstance(v, int):
                    data.append(f'<c t="n"><v>{v // 100}.{v % 100:02d}</v></c>')
                else:
                    data.append(f'<c t="inlineStr"><is><t>{escape(_clean(v))}</t></is></c>')
            data.append("</row>")
        z.writestr("xl/worksheets/sheet1.xml", "".join(data) + "</sheetData></worksheet>")
    return buf.getvalue()


def _report_font(rows):
    # Не выдаём PDF с пустыми квадратами вместо букв. Путь можно настроить на сервере.
    chars = {ch for row in rows for value in row for ch in _clean(value) if ord(ch) >= 32 and not ch.isspace()}
    paths = (os.environ.get("URTRUCK_REPORT_FONT"),
             "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
             "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "DejaVuSans.ttf")
    for path in filter(None, paths):
        try:
            font = ImageFont.truetype(path, 22)
            def glyph(ch):
                mask = font.getmask(ch)
                return mask.size, bytes(mask)
            missing = glyph(chr(0x10FFFF))
            if all(glyph(ch) != missing for ch in chars):
                return font
        except (OSError, ValueError, OverflowError):
            continue
    raise ValueError("report_font_unavailable")


def _pdf(rows):
    font = _report_font(rows)
    pages = []
    y = 1600
    for row in rows:
        line = "   ·   ".join(f"{v // 100}.{v % 100:02d}" if isinstance(v, int) else _clean(v)
                              for v in row if v != "")
        while line:
            if y > 1480:
                if len(pages) >= 16:
                    raise ValueError("report_too_large")
                page = Image.new("RGB", (1120, 1584), "white")
                pages.append(page)
                draw = ImageDraw.Draw(page)
                draw.rectangle((0, 0, 1120, 86), fill="#183C3D")
                draw.text((50, 28), f"UrTruck    /    {len(pages)}", font=font, fill="white")
                y = 125
            length = min(85, len(line))
            while font.getlength(line[:length]) > 1010:
                length -= 1
            draw.text((50, y), line[:length], font=font, fill="#183C3D")
            line = line[length:]
            y += 34
        y += 12
    buf = io.BytesIO()
    pages[0].save(buf, format="PDF", resolution=135, save_all=True, append_images=pages[1:])
    return buf.getvalue()


def render_report(t, labels, kind):
    entries = t["entries"]
    period = (entries[-1]["spent_on"] + " — " + entries[0]["spent_on"]) if entries else t["trip_on"]
    rows = [[t["title"] or t["vehicle_plate"] or t["trip_on"]],
            [" → ".join(filter(None, [t["from_city"], t["to_city"]])), t["waybill"] or ""],
            [period, labels["records"], str(len(entries))],
            [labels[k] for k in ("date", "category", "amount", "currency", "receipt", "comment")]]
    totals = {}
    for e in entries:
        cur = e["currency"]
        totals[cur] = totals.get(cur, 0) + e["amount_minor"]
        rows.append([e["spent_on"], labels.get(e["category"], e["category"]), e["amount_minor"],
                     cur, "+" if e["has_receipt"] else "", e["description"]])
    for cur, amount in sorted(totals.items()):
        rows.append([labels["total"], "", amount, cur])
    return _xlsx(rows) if kind == "xlsx" else _pdf(rows)
