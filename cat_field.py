"""Elmer axisymmetric reference loop and a calibrated feline side projection."""

from bisect import bisect_right
import math
from pathlib import Path
from xml.etree import ElementTree as ET

GAP = 0.03
CAT_COILS = {
    "reference": (1, (0.09, 0.11, -0.005, 0.005)),
    "ring-200": (200, (0.125, 0.135, -0.00475, 0.00475)),
}


def cat_settings(data):
    if not isinstance(data, dict):
        raise ValueError("Model ölçüleri eksik.")
    clean = {}
    for key, lower, upper in (("length", 150, 600), ("height", 60, 300)):
        value = data.get(key)
        if type(value) not in (int, float) or not lower <= value <= upper:
            raise ValueError(f"Gövde ölçülerini kontrol edin. Uzunluk 150–600 mm, yükseklik 60–300 mm olmalıdır.")
        clean[key] = round(value, 2)
    coil = data.get("coil", "reference")
    if not isinstance(coil, str) or coil not in CAT_COILS:
        raise ValueError("Geçerli bir bobin modeli seçin.")
    clean["coil"] = coil
    if "width" in data:
        width = data["width"]
        if type(width) not in (int, float) or not 50 <= width <= 300:
            raise ValueError("Gövde genişliği 50–300 mm olmalıdır.")
        clean["width"] = round(width, 2)
    return clean


def axis_points(anchors, step):
    result = []
    for left, right in zip(anchors, anchors[1:]):
        count = math.ceil((right - left) / step)
        result.extend(round(left + (right - left) * i / count, 9) for i in range(count))
    return result + [anchors[-1]]


def make_mesh(folder, winding):
    radii = axis_points((0, 0.075, *winding[:2], 0.16, 0.5, 0.8), 0.008)
    heights = axis_points((-0.75, -0.02, *winding[2:], 0.02, 0.5, 0.75), 0.008)
    nr, nz = len(radii), len(heights)
    mesh = folder / "ring"
    mesh.mkdir()

    def node(i, j):
        return j * nr + i + 1

    def cell(i, j):
        return j * (nr - 1) + i + 1

    nodes = [f"{node(i, j)} -1 {r} {z} 0\n" for j, z in enumerate(heights) for i, r in enumerate(radii)]
    elements, boundary = [], []

    def edge(parent, a, b):
        boundary.append(f"{len(boundary) + 1} 1 {parent} 0 202 {a} {b}\n")

    for j in range(nz - 1):
        z = (heights[j] + heights[j + 1]) / 2
        for i in range(nr - 1):
            r = (radii[i] + radii[i + 1]) / 2
            body = 2 if winding[0] < r < winding[1] and winding[2] < z < winding[3] else 1
            parent = cell(i, j)
            a, b, c, d = node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)
            elements.append(f"{parent} {body} 404 {a} {b} {c} {d}\n")
            if i == 0:
                edge(parent, d, a)
            if i == nr - 2:
                edge(parent, b, c)
            if j == 0:
                edge(parent, a, b)
            if j == nz - 2:
                edge(parent, c, d)
    (mesh / "mesh.header").write_text(
        f"{len(nodes)} {len(elements)} {len(boundary)}\n2\n202 {len(boundary)}\n404 {len(elements)}\n", encoding="ascii",
    )
    for name, rows in (("nodes", nodes), ("elements", elements), ("boundary", boundary)):
        (mesh / f"mesh.{name}").write_text("".join(rows), encoding="ascii")
    return radii, heights


def read_map(output, axes, settings):
    vtu = next(output.glob("ring*.vtu"), None)
    if vtu is None:
        raise ValueError("Elmer halka bobin alan dosyasını yazmadı.")
    try:
        piece = ET.parse(vtu).find("./UnstructuredGrid/Piece")
    except ET.ParseError as error:
        raise ValueError("Elmer alan dosyası okunamadı.") from error
    if piece is None:
        raise ValueError("Elmer alan dosyasında çözüm ağı bulunamadı.")
    points = iter(map(float, piece.find("./Points/DataArray").text.split()))
    fields = {array.attrib["Name"].lower(): array for array in piece.findall("./PointData/DataArray")}
    flux = fields.get("magnetic flux density")
    if flux is None:
        raise ValueError(f"Elmer B alanı bulunamadı. Çıktı alanları: {', '.join(fields)}")
    components = int(flux.attrib.get("NumberOfComponents", "3"))
    values = iter(map(float, flux.text.split()))
    radii, heights = axes

    def grid_node(axis, value):
        i = bisect_right(axis, value)
        nearby = axis[max(0, i - 1):i + 1]
        nearest = min(nearby, key=lambda coordinate: abs(coordinate - value))
        if abs(nearest - value) > 1e-6:
            raise ValueError("Elmer ağ koordinatları beklenen halka ağıyla uyuşmadı.")
        return nearest

    table = {
        (grid_node(radii, r), grid_node(heights, z)): sample
        for (r, z, _), sample in zip(zip(points, points, points), zip(*[values] * components), strict=True)
    }

    def sample(r, z):
        i = max(0, min(bisect_right(radii, r) - 1, len(radii) - 2))
        j = max(0, min(bisect_right(heights, z) - 1, len(heights) - 2))
        r0, r1 = radii[i:i + 2]
        z0, z1 = heights[j:j + 2]
        u, v = (r - r0) / (r1 - r0), (z - z0) / (z1 - z0)
        vector = [
            (1 - u) * ((1 - v) * a + v * b) + u * ((1 - v) * c + v * d)
            for a, b, c, d in zip(table[r0, z0], table[r0, z1], table[r1, z0], table[r1, z1])
        ]
        return math.hypot(*vector) * 1e6

    # The feline model is a sampling mask in the air solution (no tissue properties).
    width, height = 100, 70
    extent = [-155, 233, -265, -50]
    x0, x1, y0, y1 = extent
    pixels = [
        round(sample(abs(x0 + (x1 - x0) * i / (width - 1)) * settings["length"] / 300_000,
                     GAP + (y1 - (y1 - y0) * j / (height - 1) - y0) * settings["height"] / 144_000), 5)
        for j in range(height) for i in range(width)
    ]
    top = None
    if "width" in settings:
        z_mid = GAP + 74 * settings["height"] / 144_000
        top_extent = [-155, 233, -93, 114]
        top_pixels = [
            round(sample(math.hypot(
                (x0 + (x1 - x0) * i / (width - 1)) * settings["length"] / 300_000,
                (-93 + 207 * j / (height - 1)) * settings["width"] / 144_000,
            ), z_mid), 5)
            for j in range(height) for i in range(width)
        ]
        top = {"extent": top_extent, "values": top_pixels, "heightMm": round(z_mid * 1000, 1)}
    turns, winding = CAT_COILS[settings["coil"]]
    radius = (winding[0] + winding[1]) / 2
    axis_b = sample(0, GAP)
    expected = 2e-7 * math.pi * radius ** 2 / (radius ** 2 + GAP ** 2) ** 1.5 * 1e6
    if (not all(math.isfinite(value) for value in pixels + (top["values"] if top else [])) or
            not math.isfinite(axis_b) or abs(axis_b / expected - 1) > 0.12):
        raise ValueError("Elmer halka bobin denetimi beklenen eksen alanıyla uyuşmadı.")
    return {"model": "cat-reference-ring", "settings": settings, "width": width, "height": height,
            "extent": extent, "values": pixels, "axisB": axis_b, "axisCheck": expected,
            "turns": turns, "top": top}


def prepare_case(folder, template: Path, settings):
    _, winding = CAT_COILS[settings["coil"]]
    axes = make_mesh(folder, winding)
    (folder / "results").mkdir()
    area = (winding[1] - winding[0]) * (winding[3] - winding[2])
    text = template.read_text(encoding="utf-8").replace("WINDING_CURRENT_DENSITY", f"{1 / area:.12g}")
    (folder / "cat-ring.sif").write_text(text, encoding="utf-8")
    return axes
