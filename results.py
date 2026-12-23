"""Convert Elmer output to the compact data shown in the workspace."""

import json
import math
import re
from pathlib import Path


CW_FT_50_CONDUCTING_BODY = 2


def significant_field_value(value):
    return float(f"{value:.7g}")


def line_profiles(output):
    names = (output / "cizgiler.dat.names").read_text(encoding="utf-8")
    columns = {
        name.strip().lower(): int(index) - 1
        for index, name in re.findall(r"^\s*(\d+):\s*(.+)$", names, re.MULTILINE)
    }
    b_indices = field_indices(columns, "magnetic flux density")
    e_indices = field_indices(columns, "electric field")
    axis, depths = {}, {0.5: {}, 3: {}, 8: {}, 18: {}, 28: {}}
    with (output / "cizgiler.dat").open(encoding="utf-8") as samples:
        for sample in samples:
            values = sample.split()
            if not values:
                continue
            x, y, z = (
                round(float(values[columns[f"coordinate {i}"]]) * 1000, 6)
                for i in (1, 2, 3)
            )
            if y != 0:
                continue
            if x == 0:
                axis[z] = significant_field_value(math.hypot(*(float(values[i]) for i in b_indices)) * 1e6)
            depth = round(-z - 2, 6)
            if depth in depths:
                depths[depth][x] = significant_field_value(math.hypot(*(float(values[i]) for i in e_indices)) * 1e3)
    # Each transverse profile also contains x=0. Only the axial grid belongs to B.
    axis = {z: value for z, value in axis.items() if abs(z - round(z)) < 1e-6}
    if not axis or any(not profile for profile in depths.values()):
        raise ValueError("Elmer çıktısında beklenen alan profilleri bulunamadı.")
    return {
        "axis": sorted(axis.items()),
        "depths": [{"depth": depth, "points": sorted(profile.items())} for depth, profile in depths.items()],
    }


def field_indices(columns, name):
    return [columns[f"{name} {part} {i}"] for part in ("re", "im") for i in (1, 2, 3)]


def field_section(vtu):
    import numpy as np
    from vtkmodules.util.numpy_support import vtk_to_numpy
    from vtkmodules.vtkCommonDataModel import vtkDataObject, vtkImageData
    from vtkmodules.vtkFiltersCore import vtkProbeFilter, vtkThreshold
    from vtkmodules.vtkIOXML import vtkXMLUnstructuredGridReader

    reader = vtkXMLUnstructuredGridReader()
    reader.SetFileName(str(vtu))
    reader.UpdateInformation()
    point_arrays = reader.GetPointDataArraySelection()
    point_arrays.DisableAllArrays()
    cell_arrays = reader.GetCellDataArraySelection()
    cell_arrays.DisableAllArrays()
    cell_arrays.EnableArray("GeometryIds")
    for name in ("magnetic flux density", "electric field"):
        for part in ("re", "im"):
            point_arrays.EnableArray(f"{name} {part}")
    reader.Update()
    volume = reader.GetOutput()
    if volume.GetNumberOfCells() == 0:
        raise ValueError("VTU dosyasında geçerli bir çözüm ağı bulunamadı.")
    if volume.GetCellData().GetArray("GeometryIds") is None:
        raise ValueError("VTU dosyasında iletken ortamı ayıran GeometryIds alanı bulunamadı.")

    # Interpolate E using only cells in the conducting block, including its surface.
    conducting = vtkThreshold()
    conducting.SetInputData(volume)
    conducting.SetInputArrayToProcess(0, 0, 0, vtkDataObject.FIELD_ASSOCIATION_CELLS, "GeometryIds")
    conducting.SetLowerThreshold(CW_FT_50_CONDUCTING_BODY)
    conducting.SetUpperThreshold(CW_FT_50_CONDUCTING_BODY)
    conducting.SetThresholdFunction(vtkThreshold.THRESHOLD_BETWEEN)
    conducting.Update()
    if conducting.GetOutput().GetNumberOfCells() == 0:
        raise ValueError("VTU dosyasında CW-FT-50 iletken ortam gövdesi bulunamadı.")

    # Elmer output uses metres after Coordinate Scaling. Snapshots record mm.
    xmin, zmin = -48, -35
    columns, rows = 97, 81
    grid = vtkImageData()
    grid.SetDimensions(columns, 1, rows)
    grid.SetOrigin(xmin / 1000, 0, zmin / 1000)
    grid.SetSpacing(0.001, 0.001, 0.001)

    def sample(source, name, scale):
        probe = vtkProbeFilter()
        probe.SetInputData(grid)
        probe.SetSourceData(source)
        probe.Update()
        points = probe.GetOutput().GetPointData()
        valid = vtk_to_numpy(points.GetArray("vtkValidPointMask")).astype(bool)
        if not valid.any():
            raise ValueError(f"y = 0 düzlemi {name} alanının çözüm ağıyla kesişmiyor.")
        real = points.GetArray(f"{name} re")
        imaginary = points.GetArray(f"{name} im")
        if real is None or imaginary is None:
            raise ValueError(f"VTU dosyasında {name} alanı eksik.")
        values = np.sqrt((vtk_to_numpy(real) ** 2 + vtk_to_numpy(imaginary) ** 2).sum(axis=1)) * scale
        return [
            significant_field_value(value) if present and math.isfinite(value) else None
            for value, present in zip(values, valid)
        ]

    return {
        "x": xmin, "z": zmin, "columns": columns, "rows": rows, "step": 1,
        "b": sample(volume, "magnetic flux density", 1e6),
        "e": sample(conducting.GetOutput(), "electric field", 1e3),
    }


def read_result(output, *, settings, label):
    vtu = next(output.glob("torus*_t*.vtu"), None)
    if vtu is None:
        raise ValueError("Elmer VTU sonuç dosyası bulunamadı.")
    result = {
        "label": label,
        "settings": settings,
        **line_profiles(output),
        "section": field_section(vtu),
    }
    return result


def write_result(path, result):
    path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Arşivlenmiş 100 Hz Elmer örneğini uygulamaya aktarın.")
    parser.add_argument("elmer_results", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    write_result(args.destination, read_result(
        args.elmer_results,
        settings={"frequency": 100, "current": 1, "connection": "B"},
        label="Arşivlenmiş Elmer çözümü",
    ))
