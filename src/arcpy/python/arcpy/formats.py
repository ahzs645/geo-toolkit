"""The files tools read and write: shapefiles, Excel, JSON, KML and GPX."""
import datetime
import html
import io
import json
import os
import re
import xml.etree.ElementTree as ET
import zipfile

import shapely
from shapely.geometry import mapping, LineString, MultiLineString, MultiPolygon, Point as SPoint, Polygon as SPolygon
from shapely.geometry.polygon import orient

from .app import APP
from .core import Result, choice, find, flag, key, layer_of, listed, new, several, shapes, tool
from .data import Field, SpatialReference, only
from .management import copied
from .state import ExecuteError, Unsupported, state

WORLD = 4326


@tool("conversion.FeatureClassToShapefile")
def FeatureClassToShapefile(Input_Features, Output_Folder):
    for item, path in several(listed(Input_Features), Output_Folder, ".shp"):
        copied(item, path)
    return Result(Output_Folder)


@tool("conversion.TableToDBASE")
def TableToDBASE(Input_Table, Output_Folder):
    for item, path in several(listed(Input_Table), Output_Folder, ".dbf"):
        copied(item, path, table=True)
    return Result(Output_Folder)


# --- Excel


def _letters(n):
    out = ""
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def _cell(r, c, v):
    at = _letters(c) + str(r)
    if v is None:
        return ""
    if isinstance(v, bool):
        return '<c r="%s" t="b"><v>%d</v></c>' % (at, v)
    if isinstance(v, (int, float)):
        return '<c r="%s"><v>%r</v></c>' % (at, v)
    if isinstance(v, datetime.date):
        v = v if isinstance(v, datetime.datetime) else datetime.datetime(v.year, v.month, v.day)
        return '<c r="%s" s="1"><v>%r</v></c>' % (at, (v - datetime.datetime(1899, 12, 30)).total_seconds() / 86400)
    return '<c r="%s" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>' % (at, html.escape(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(v)), quote=False))


def workbook(path, sheets):
    """An .xlsx with one table per (name, rows): text, numbers and dates."""
    head, used, names = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', set(), []
    for name, _ in sheets:
        base = s = re.sub(r"[\[\]:*?/\\]", "_", name)[:31] or "Sheet"
        n = 1
        while s.lower() in used:
            s, n = "%s_%d" % (base[:28], n), n + 1
        used.add(s.lower())
        names.append(s)
    main, rel, pack = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://schemas.openxmlformats.org/package/2006/"
    kind = "application/vnd.openxmlformats-officedocument.spreadsheetml."
    numbers = range(1, len(names) + 1)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", head + '<Types xmlns="%scontent-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="%ssheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="%sstyles+xml"/>%s</Types>' % (
            pack, kind, kind, "".join('<Override PartName="/xl/worksheets/sheet%d.xml" ContentType="%sworksheet+xml"/>' % (i, kind) for i in numbers)))
        z.writestr("_rels/.rels", head + '<Relationships xmlns="%srelationships"><Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % (pack, rel))
        z.writestr("xl/workbook.xml", head + '<workbook xmlns="%s" xmlns:r="%s"><sheets>%s</sheets></workbook>' % (main, rel, "".join('<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (html.escape(n), i, i) for i, n in zip(numbers, names))))
        z.writestr("xl/_rels/workbook.xml.rels", head + '<Relationships xmlns="%srelationships">%s<Relationship Id="rId%d" Type="%s/styles" Target="styles.xml"/></Relationships>' % (
            pack, "".join('<Relationship Id="rId%d" Type="%s/worksheet" Target="worksheets/sheet%d.xml"/>' % (i, rel, i) for i in numbers), len(names) + 1, rel))
        z.writestr("xl/styles.xml", head + '<styleSheet xmlns="%s"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf numFmtId="164" applyNumberFormat="1" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' % main)
        for i, (_, rows) in zip(numbers, sheets):
            z.writestr("xl/worksheets/sheet%d.xml" % i, head + '<worksheet xmlns="%s"><sheetData>%s</sheetData></worksheet>' % (main, "".join('<row r="%d">%s</row>' % (r, "".join(_cell(r, c, v) for c, v in enumerate(row, 1))) for r, row in enumerate(rows, 1))))


@tool("conversion.TableToExcel")
def TableToExcel(Input_Table, Output_Excel_File, Use_field_alias_as_column_header="NAME", Use_domain_and_subtype_description="CODE"):
    path = str(Output_Excel_File)
    if path.lower().endswith(".xls"):
        raise Unsupported("Table To Excel for the old .xls format (choose .xlsx)")
    alias, items, sheets = flag(Use_field_alias_as_column_header, "ALIAS", "NAME"), listed(Input_Table), []
    flag(Use_domain_and_subtype_description, "DESCRIPTION", "CODE")  # layers here have no coded values, so both read the same
    path = path if path.lower().endswith(".xlsx") else path + ".xlsx"
    for item in items:
        (d, ids), layer = find(item), layer_of(item)
        keep = [f for f in d.all_fields() if f.type != "Geometry"]
        name = os.path.splitext(re.split(r"[\\/]", path)[-1])[0] if len(items) == 1 else layer.name if layer else d.name
        sheets.append((name, [[f.aliasName if alias else f.name for f in keep], *([d.get(i, f.name) for f in keep] for i in ids)]))
    path = state.file(path)
    workbook(path, sheets)
    return Result(path)


def _open(path):
    """What names the sheets of a workbook, and what gives the rows of one of them."""
    if path.lower().endswith(".xls"):
        import xlrd
        book = xlrd.open_workbook(path)

        def value(c):
            if c.ctype == xlrd.XL_CELL_DATE:
                at = xlrd.xldate_as_datetime(c.value, book.datemode)
                return at.time() if c.value < 1 else at
            return None if c.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK) else "#N/A" if c.ctype == xlrd.XL_CELL_ERROR else bool(c.value) if c.ctype == xlrd.XL_CELL_BOOLEAN else c.value

        def rows(name):
            sheet = book.sheet_by_name(name)
            return [[value(c) for c in sheet.row(r)] for r in range(sheet.nrows)]
        return book.sheet_names(), {}, rows
    import openpyxl
    book = openpyxl.load_workbook(path, data_only=True)
    return [s.title for s in book.worksheets], book.defined_names, lambda name: [list(r) for r in book[name].iter_rows(min_row=1, min_col=1, values_only=True)]


def _span(text):
    """"B2:D10" as its first and last row and column."""
    m = re.fullmatch(r"\$?([A-Za-z]{1,3})\$?(\d+):\$?([A-Za-z]{1,3})\$?(\d+)", str(text).strip())
    if m:
        column = lambda letters: sum((ord(ch) - 64) * 26**i for i, ch in enumerate(reversed(letters.upper())))
        left, top, right, bottom = column(m[1]), int(m[2]), column(m[3]), int(m[4])
        if 1 <= top <= bottom and left <= right:
            return top, bottom, left, right
    raise ExecuteError("ERROR 000840: %s is not a cell range such as A2:C10" % text)


def _column_type(values, old):
    """The type of a column is that of all its cells. What differs is text."""
    kinds = {"text" if isinstance(v, (str, bool, datetime.time, datetime.timedelta)) else "date" if isinstance(v, datetime.date) else "number" for v in values if v is not None}
    if kinds == {"date"}:
        return "Date"
    if kinds != {"number"}:
        return "String"
    if any(v != int(v) for v in values if v is not None):
        return "Double"
    most = max(abs(v) for v in values if v is not None)
    return "SmallInteger" if most < 32768 and not old else "Integer" if most < 2**31 else "Double"


def _plain(v):
    if isinstance(v, bool):
        return str(v).upper()
    if isinstance(v, float) and v == int(v):
        return str(int(v))
    return str(v)


@tool("conversion.ExcelToTable")
def ExcelToTable(Input_Excel_File, Output_Table, Sheet=None, field_names_row=1, cell_range=None):
    path = str(Input_Excel_File).replace("\\", "/")
    if not os.path.isfile(path):
        raise ExecuteError("ERROR 000732: Input Excel File: Dataset %s does not exist or is not supported" % Input_Excel_File)
    sheets, named, rows_of = _open(path)
    head = 1 if field_names_row in (None, "", "#") else int(field_names_row)
    wanted = str(Sheet or "").strip().strip("'").rstrip("$") or sheets[0]
    sheet = next((s for s in sheets if s.lower() == wanted.lower()), None)
    area = _span(cell_range) if cell_range not in (None, "", "#") else None
    if sheet is None:
        name = next((n for n in named if n.lower() == wanted.lower()), None)
        places = list(named[name].destinations) if name else []
        if len(places) != 1 or ":" not in places[0][1]:
            raise ExecuteError("ERROR 000732: Sheet Or Named Range: %s is not in %s, which has %s" % (wanted, path.split("/")[-1], ", ".join([*sheets, *(n for n in named)])))
        sheet, area = places[0][0], _span(places[0][1])
        head = area[0]
    grid = rows_of(sheet)
    top, bottom, left, right = area or (1, len(grid), 1, max(map(len, grid), default=0))
    cell = lambda r, c: grid[r - 1][c - 1] if r <= len(grid) and c <= len(grid[r - 1]) else None
    lines = [[None if (v := cell(r, c)) in ("", "#N/A") else v for c in range(left, right + 1)] for r in range(top, bottom + 1) if r != head and (area or r > head)]
    while lines and not any(v is not None for v in lines[-1]):
        lines.pop()
    names, used = [], {"objectid"}
    for c in range(left, right + 1):
        said = cell(head, c) if head else None
        label = "COL_" + _letters(c) if said in (None, "") else _plain(said)
        base = name = re.sub(r"^(?=[\d_])", "F", re.sub(r"\W", "_", label.strip(), flags=re.A)) or "COL_" + _letters(c)
        n = 0
        while name.lower() in used:
            n += 1
            name = "%s_%d" % (base, n)
        used.add(name.lower())
        names.append((name, label))
    fields = []
    for i, (name, label) in enumerate(names):
        column = [line[i] for line in lines]
        kind = _column_type(column, path.lower().endswith(".xls"))
        if kind == "String":
            for line in lines:
                line[i] = None if line[i] is None else _plain(line[i])
        fields.append(Field(name, kind, max([255, *(len(line[i]) for line in lines if line[i])]) if kind == "String" else None, label))
    o = new(Output_Table, None, None, fields)
    for line in lines:
        o.add({f.name: f.check(v) for f, v in zip(fields, line)}, None)
    return Result(o.path)


# --- JSON


def _turned(s):
    """GeoJSON wants outer rings to run left."""
    return orient(s) if s.geom_type == "Polygon" else MultiPolygon([orient(p) for p in s.geoms]) if s.geom_type == "MultiPolygon" else s


def _esri(s, kind):
    if s is None:
        return None
    if kind == "Point":
        return {"x": s.x, "y": s.y, **({"z": s.z} if s.has_z else {})}
    parts = list(getattr(s, "geoms", [s]))
    if kind == "Polygon":
        return {"rings": [[list(c) for c in r.coords] for p in (orient(p, -1) for p in parts) for r in (p.exterior, *p.interiors)]}
    return {"points": [list(p.coords[0]) for p in parts]} if kind == "Multipoint" else {"paths": [[list(c) for c in p.coords] for p in parts]}


@tool("conversion.FeaturesToJSON", fixed={"include_m_values": ("NO_M_VALUES", "FALSE")})
def FeaturesToJSON(in_features, out_json_file, format_json="NOT_FORMATTED", include_z_values="NO_Z_VALUES", include_m_values="NO_M_VALUES", geoJSON="NO_GEOJSON", outputToWGS84="KEEP_INPUT_SR", use_field_alias="USE_FIELD_NAME"):
    d, ids = find(in_features)
    geo, world, alias = flag(geoJSON, "GEOJSON", "NO_GEOJSON"), flag(outputToWGS84, "WGS84", "KEEP_INPUT_SR"), flag(use_field_alias, "USE_FIELD_ALIAS", "USE_FIELD_NAME")
    path = str(out_json_file)
    if not re.search(r"(?i)\.(geo)?json$", path):
        path += ".geojson" if geo else ".json"
    sr = SpatialReference(WORLD) if world else d.sr
    g, keep = shapes(d, ids, sr), [f for f in d.all_fields() if f.type != "Geometry"]
    high = flag(include_z_values, "Z_VALUES", "NO_Z_VALUES") and d.hasZ
    if not high:
        g = {i: shapely.force_2d(s) for i, s in g.items()}

    def plain(v):
        return int((v - datetime.datetime(1970, 1, 1)).total_seconds() * 1000) if isinstance(v, datetime.datetime) else v
    rows = [(i, {f.aliasName if alias else f.name: plain(d.get(i, f.name)) for f in keep}, g.get(i)) for i in ids]
    code = sr.factoryCode if sr and sr.crs else 0
    if geo:
        out = {"type": "FeatureCollection", **({"crs": {"type": "name", "properties": {"name": "EPSG:%d" % code}}} if code else {}),
               "features": [{"type": "Feature", "id": i, "geometry": s and mapping(_turned(s)), "properties": a} for i, a, s in rows]}
    else:
        out = {"displayFieldName": "", "fieldAliases": {f.name: f.aliasName for f in keep}, "geometryType": "esriGeometry" + str(d.shape), **({"hasZ": True} if high else {}), "spatialReference": {"wkid": code, "latestWkid": code} if code else {},
               "fields": [{"name": f.name, "type": "esriFieldType" + (f.type if f.type in ("OID", "Integer", "SmallInteger", "Double", "Single", "Date") else "String"), "alias": f.aliasName, **({"length": f.length} if f.type == "String" else {})} for f in keep],
               "features": [{"attributes": a, "geometry": _esri(s, d.shape)} for _, a, s in rows]}
    path = state.file(path)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2 if flag(format_json, "FORMATTED", "NOT_FORMATTED") else None, ensure_ascii=False)
    return Result(path)


# --- KML

KML = "http://www.opengis.net/kml/2.2"


def _text(v):
    return "&lt;Null&gt;" if v is None else html.escape(str(v), quote=False)


def _line(coords):
    return "<coordinates>%s</coordinates>" % " ".join("%.10g,%.10g,0" % c[:2] for c in coords)


def _placed(s, mode):
    if s.geom_type == "Point":
        return "<Point><altitudeMode>%s</altitudeMode>%s</Point>" % (mode, _line(s.coords))
    if s.geom_type == "Polygon":
        s = orient(s)
        return "<Polygon><extrude>0</extrude><altitudeMode>%s</altitudeMode><outerBoundaryIs><LinearRing>%s</LinearRing></outerBoundaryIs>%s</Polygon>" % (
            mode, _line(s.exterior.coords), "".join("<innerBoundaryIs><LinearRing>%s</LinearRing></innerBoundaryIs>" % _line(r.coords) for r in s.interiors))
    return "<LineString><tessellate>1</tessellate><altitudeMode>%s</altitudeMode>%s</LineString>" % (mode, _line(s.coords))


@tool("conversion.LayerToKML", fixed={"is_composite": ("FALSE",), "boundary_box_extent": ("DEFAULT",)})
def LayerToKML(layer, out_kmz_file, layer_output_scale=0, is_composite="NO_COMPOSITE", boundary_box_extent=None, image_size=1024, dpi_of_client=96, ignore_zvalue="CLAMPED_TO_GROUND"):
    """Features with a table of the layer's visible fields. The size and resolution are for pictures, which are not made here."""
    path = str(out_kmz_file)
    path = path if path.lower().endswith((".kmz", ".kml")) else path + ".kmz"
    title = os.path.splitext(re.split(r"[\\/]", path)[-1])[0]
    mode = {"RELATIVE_TO_GROUND": "relativeToGround", "ABSOLUTE": "absolute", "CLAMPED_TO_GROUND": "clampToGround"}[choice(ignore_zvalue, "CLAMPED_TO_GROUND", "RELATIVE_TO_GROUND", "ABSOLUTE")]
    out = ['<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="%s"><Document id="doc"><name>%s</name>' % (KML, html.escape(title)),
           '<Style id="s0"><IconStyle><scale>0.8</scale></IconStyle><LineStyle><color>ff3c3cc8</color><width>2</width></LineStyle><PolyStyle><color>66aad4e6</color><outline>1</outline></PolyStyle></Style>']
    n = 0
    for item in listed(layer):
        (d, ids), of = find(item), layer_of(item)
        keep = [f for f in d.all_fields() if f.type != "Geometry"]
        # What names a feature on the map: a field with "name" in its own name, or else the first text.
        named = next((f.name for f in keep if "name" in f.name.lower()), None) or next((f.name for f in keep if f.type == "String"), keep[0].name)
        out.append("<Folder><name>%s</name><visibility>1</visibility>" % html.escape(of.name if of else d.name))
        for i, g in shapes(d, ids, SpatialReference(WORLD)).items():
            name = html.escape(str(d.get(i, named) if d.get(i, named) is not None else ""))
            rows = "".join("<tr><td>%s</td><td>%s</td></tr>" % (html.escape(f.aliasName), _text(d.get(i, f.name))) for f in keep)
            table = '<html><body><table border="1"><tr><th colspan="2">%s</th></tr>%s</table></body></html>' % (name, rows)
            out.append('<Placemark id="ID_%05d"><name>%s</name><visibility>1</visibility><description><![CDATA[%s]]></description><styleUrl>#s0</styleUrl><MultiGeometry>%s</MultiGeometry></Placemark>' % (
                n, name, table.replace("]]>", "]]&gt;"), "".join(_placed(p, mode) for p in getattr(g, "geoms", [g]))))
            n += 1
        out.append("</Folder>")
    data = "".join([*out, "</Document></kml>"]).encode("utf-8")
    path = state.file(path)
    if path.lower().endswith(".kml"):
        with open(path, "wb") as f:
            f.write(data)
    else:
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("doc.kml", data)
    state.say(0, "The KML has plain symbols, not those of the map.")
    return Result(path)


def _tag(e):
    return e.tag.rpartition("}")[2] if isinstance(e.tag, str) else ""


def _child(e, name):
    return next((c for c in e if _tag(c) == name), None)


def _say(e, name):
    c = _child(e, name)
    return c.text.strip() if c is not None and c.text else None


def _coords(e):
    return [tuple(map(float, c.split(",")[:2])) for c in (_say(e, "coordinates") or "").split()]


def _opened(path, what):
    if not os.path.isfile(str(path)):
        raise ExecuteError("ERROR 000732: %s %s does not exist" % (what, str(path).replace("\\", "/").split("/")[-1]))
    with open(str(path), "rb") as f:
        return f.read()


def _parsed(raw, what):
    # Entities are only of use to blow a file up, and neither format has them.
    if b"<!ENTITY" in raw:
        raise ExecuteError("This %s holds entity declarations, which are not read." % what)
    try:
        return ET.fromstring(raw)
    except ET.ParseError as e:
        raise ExecuteError("The %s cannot be read: %s" % (what, e)) from None


def _placemark(e, folder, made, skipped):
    found, mode = {"Points": [], "Lines": [], "Polygons": []}, None
    for c in e.iter():
        t = _tag(c)
        if t == "Point" and _coords(c):
            found["Points"].append(SPoint(_coords(c)[0]))
        elif t == "LineString" and len(_coords(c)) > 1:
            found["Lines"].append(LineString(_coords(c)))
        elif t == "Polygon":
            rings = [r for b in ("outerBoundaryIs", "innerBoundaryIs") for part in c if _tag(part) == b for ring in part if _tag(ring) == "LinearRing" and len(r := _coords(ring)) > 3]
            if rings:
                found["Polygons"].append(SPolygon(rings[0], rings[1:]))
        elif t in ("Model", "Track", "MultiTrack", "ExtendedData"):
            skipped.add(t)
        elif t == "altitudeMode":
            mode = (c.text or "").strip()
    row = {"Name": (_say(e, "name") or "")[:255] or None, "FolderPath": "/".join(folder), "AltMode": {"relativeToGround": 1, "absolute": 2}.get(mode, 0), "Base": 0.0, "Snippet": _say(e, "Snippet"), "PopupInfo": _say(e, "description")}
    made["Points"] += [(row, p) for p in found["Points"]]
    for k, dimension, many in (("Lines", 1, MultiLineString), ("Polygons", 2, MultiPolygon)):
        if found[k]:
            g = found[k][0] if len(found[k]) == 1 else many(found[k])
            g = only(g if g.is_valid else shapely.make_valid(g), dimension)
            if g is not None:
                made[k].append((row, g))


@tool("conversion.KMLToLayer", fixed={"include_groundoverlay": ("NO_GROUNDOVERLAY", "FALSE")})
def KMLToLayer(in_kml_file, output_folder, output_data=None, include_groundoverlay=None):
    raw = _opened(in_kml_file, "The KML file")
    if raw[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            inside = [n for n in z.namelist() if n.lower().endswith(".kml")]
            if not inside:
                raise ExecuteError("The KMZ holds no KML.")
            raw = z.read(next((n for n in inside if n.lower() == "doc.kml"), inside[0]))
    made, skipped = {"Points": [], "Lines": [], "Polygons": []}, set()

    def walk(e, folder):
        kind = _tag(e)
        if kind in ("Document", "Folder"):
            folder = [*folder, _say(e, "name") or ""]
        if kind == "Placemark":
            return _placemark(e, folder, made, skipped)
        if kind in ("GroundOverlay", "NetworkLink", "PhotoOverlay", "ScreenOverlay"):
            skipped.add(kind)
        for c in e:
            walk(c, folder)
    walk(_parsed(raw, "KML"), [])
    if skipped:
        state.say(1, "Not read from the KML: " + ", ".join(sorted(skipped)))
    name = str(output_data or os.path.splitext(str(in_kml_file).replace("\\", "/").split("/")[-1])[0])
    base, sr = key("%s/%s.gdb" % (output_folder, name)), SpatialReference(WORLD)
    state.places.update({base.lower(): None, base.lower() + "/placemarks": sr})
    for k, shape in (("Points", "Point"), ("Lines", "Polyline"), ("Polygons", "Polygon")):
        if made[k]:
            d = new("%s/Placemarks/%s" % (base, k), shape, sr, [Field("Name", "String", 255), Field("FolderPath", "String", 65535), Field("AltMode", "SmallInteger"), Field("Base", "Double"), Field("Snippet", "String", 65535), Field("PopupInfo", "String", 1 << 30)])
            d.fixed = True
            for row, g in made[k]:
                d.add(row, g)
    return Result(base)


# --- GPX


@tool("conversion.GPXtoFeatures")
def GPXtoFeatures(Input_GPX_File, Output_Feature_class, Output_Type="POINTS"):
    lines = choice(Output_Type, "POINTS", "TRACKS_AS_LINES") == "TRACKS_AS_LINES"
    root, points, tracks = _parsed(_opened(Input_GPX_File, "The GPX file"), "GPX"), [], []

    def when(text):
        try:
            t = datetime.datetime.fromisoformat((text or "").replace("Z", "+00:00"))
        except ValueError:
            return None
        return t.astimezone(datetime.timezone.utc).replace(tzinfo=None) if t.tzinfo else t

    def cut(e, name):
        return (_say(e, name) or "")[:255] or None

    def place(e):
        return float(e.get("lon")), float(e.get("lat"))

    def point(e, kind, name=None):
        return {"Name": cut(e, "name") or name, "Descript": cut(e, "desc"), "Type": kind, "Comment": cut(e, "cmt"), "Symbol": cut(e, "sym"), "DateTimeS": _say(e, "time"), "Elevation": float(_say(e, "ele") or 0), "DateTime": when(_say(e, "time"))}, SPoint(place(e))
    for e in root:
        if _tag(e) == "wpt":
            points.append(point(e, "WPT"))
        elif _tag(e) in ("trk", "rte"):
            track = _tag(e) == "trk"
            parts = [[p for p in s if _tag(p) == "trkpt"] for s in e if _tag(s) == "trkseg"] if track else [[p for p in e if _tag(p) == "rtept"]]
            points += [point(p, "TRKPT" if track else "RTEPT", cut(e, "name")) for s in parts for p in s]
            tracks.append(({"Name": cut(e, "name"), "Descript": cut(e, "desc"), "Type": "TRACK" if track else "ROUTE"}, [LineString(map(place, s)) for s in parts if len(s) > 1]))
    names = (("Name", "String"), ("Descript", "String"), ("Type", "String"), ("Comment", "String"), ("Symbol", "String"), ("DateTimeS", "String"), ("Elevation", "Double"), ("DateTime", "Date"))
    out = new(Output_Feature_class, "Polyline" if lines else "Point", SpatialReference(WORLD), [Field(n, t, 255 if t == "String" else None) for n, t in (names[:3] if lines else names)])
    for row, g in tracks if lines else points:
        if not lines or g:
            out.add(row, (g[0] if len(g) == 1 else MultiLineString(g)) if lines else g)
    return Result(out.path)


# --- databases


@tool("management.CreateDatabaseConnection")
def CreateDatabaseConnection(out_folder_path, out_name, database_platform=None, instance=None, account_authentication=None, username=None, password=None, save_user_pass=None, database=None, schema=None, version_type=None, version=None, date=None, auth_type=None,
                             project_id=None, default_dataset=None, refresh_token=None, key_file=None, role=None, warehouse=None, advanced_options=None, host_url=None, client_id=None, client_secret=None, save_credentials=None, http_path=None, catalog=None, cdw_schema=None):
    """Makes only the name: no database is reached, and a login is neither read nor kept. The project's layers take the tables' places."""
    path = "%s/%s" % (str(out_folder_path).replace("\\", "/"), out_name if str(out_name).lower().endswith(".sde") else str(out_name) + ".sde")
    state.places[key(path).lower()] = None
    path = state.file(path)
    with open(path, "w"):
        pass  # an empty file, for scripts that look for it or remove it
    state.say(1, "A tool in " + APP + " makes no database connection of its own, and the login was not used. The layers this run was given take the place of the tables.")
    return Result(path)
