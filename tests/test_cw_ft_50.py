import json
import math
import os
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app
from scripts.build_web import build
from results import field_section, line_profiles


class WebVersionTests(unittest.TestCase):
    def test_published_copy_is_complete_and_uses_relative_addresses(self):
        with tempfile.TemporaryDirectory() as directory:
            build(directory)
            site = Path(directory)
            self.assertEqual(json.loads((site / "api/status").read_text("utf-8")), {"solver": False, "web": True})
            page = (site / "index.html").read_text("utf-8")
            for address in re.findall(r'(?:src|href)="([^"]+)"', page):
                if not address.startswith(("https://", "#")):
                    self.assertTrue((site / address).is_file(), address)
            for script in [*site.glob("*.js"), *site.glob("*.mjs")]:
                text = script.read_text("utf-8")
                self.assertNotRegex(text, r"""["'`]/(api|model)/|from "/""", script.name)


class TorusInputTests(unittest.TestCase):
    def test_source_conductivity_and_solver_tolerances(self):
        for frequency in (1, 107, 10000):
            for connection in ("A", "B"):
                with self.subTest(frequency=frequency, connection=connection):
                    sif = app.make_sif({"frequency": frequency, "current": 0.5, "connection": connection})
                    conductivities = [float(value) for value in re.findall(r"Electric Conductivity = ([^\s]+)", sif)]
                    self.assertEqual(conductivities[:-1], [0, 2e4])
                    self.assertTrue(math.isclose(conductivities[2], 1e-4 / frequency, rel_tol=1e-11))
                    frequencies = [float(value) for value in re.findall(r"Angular Frequency = ([^\s]+)", sif)]
                    self.assertEqual(len(frequencies), 2)
                    self.assertTrue(all(math.isclose(value, math.tau * frequency, rel_tol=1e-11) for value in frequencies))
                    currents = [float(value) for value in re.findall(r"Desired Coil Current = Real ([^\s]+)", sif)]
                    self.assertEqual(currents, [0.5, 0.5 if connection == "A" else -0.5])
                    tolerances = re.findall(r"Linear System Convergence Tolerance = ([^\s]+)", sif)
                    self.assertEqual([float(value) for value in tolerances], [1e-8, 1e-6, 1e-9])


class TorusResultTests(unittest.TestCase):
    def test_low_amplitude_e_profiles_retain_significant_digits(self):
        names = [f"coordinate {axis}" for axis in range(1, 4)]
        names += [f"{field} {part} {component}"
                  for field in ("magnetic flux density", "electric field")
                  for part in ("re", "im") for component in range(1, 4)]
        small_e = 3.14159265e-11
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / "cizgiler.dat.names").write_text(
                "\n".join(f"{number}: {name}" for number, name in enumerate(names, 1)), encoding="utf-8")
            positions = [(0, 0, 0)] + [(0.01, 0, z) for z in (-0.0025, -0.005, -0.010, -0.020, -0.030)]
            (output / "cizgiler.dat").write_text("\n".join(
                " ".join(map(str, (*position, 7e-6, 0, 0, 0, 0, 0, small_e, 0, 0, 0, 0, 0)))
                for position in positions), encoding="utf-8")
            profiles = line_profiles(output)
        self.assertEqual(profiles["axis"], [(0, 7.0)])
        self.assertEqual([item["points"][0][1] for item in profiles["depths"]], [3.141593e-8] * 5)

    def test_e_section_samples_only_the_conducting_body(self):
        from vtkmodules.vtkCommonCore import vtkDoubleArray, vtkIntArray, vtkPoints
        from vtkmodules.vtkCommonDataModel import vtkHexahedron, vtkUnstructuredGrid
        from vtkmodules.vtkIOXML import vtkXMLUnstructuredGridWriter

        volume = vtkUnstructuredGrid()
        points = vtkPoints()
        points.SetDataTypeToDouble()
        volume.SetPoints(points)
        geometry_ids = vtkIntArray()
        geometry_ids.SetName("GeometryIds")
        volume.GetCellData().AddArray(geometry_ids)
        footprint = ((-0.05, -0.01), (0.05, -0.01), (0.05, 0.01), (-0.05, 0.01))
        for body, zlo, zhi in ((2, -0.040, -0.002), (1, -0.002, 0.050)):
            cell = vtkHexahedron()
            vertices = [(x, y, z) for z in (zlo, zhi) for x, y in footprint]
            for index, (x, y, z) in enumerate(vertices):
                cell.GetPointIds().SetId(index, points.InsertNextPoint(x, y, z))
            volume.InsertNextCell(cell.GetCellType(), cell.GetPointIds())
            geometry_ids.InsertNextValue(body)
        for name, block_value, air_value in (("magnetic flux density", 2e-6, 3e-6), ("electric field", 1e-9, 2)):
            for part in ("re", "im"):
                array = vtkDoubleArray()
                array.SetName(f"{name} {part}")
                array.SetNumberOfComponents(3)
                for value in [block_value] * 8 + [air_value] * 8:
                    array.InsertNextTuple3(value if part == "re" else 0, 0, 0)
                volume.GetPointData().AddArray(array)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.vtu"
            writer = vtkXMLUnstructuredGridWriter()
            writer.SetFileName(str(path))
            writer.SetInputData(volume)
            self.assertEqual(writer.Write(), 1)
            section = field_section(path)

        surface = (-2 - section["z"]) * section["columns"]
        air = surface + section["columns"]
        self.assertEqual(section["e"][surface:air], [1e-6] * section["columns"])
        self.assertTrue(all(value is None for value in section["e"][air:]))
        self.assertEqual(section["b"][air], 3.0)
        self.assertEqual(section["b"][0], 2.0)


@unittest.skipUnless(os.environ.get("PEMF_RUN_ELMER_TESTS") == "1", "Gerçek Elmer koşuları isteğe bağlıdır.")
class TorusElmerTests(unittest.TestCase):
    def test_field_cases_at_low_reference_and_high_frequencies(self):
        solver = app.solver_path()
        self.assertIsNotNone(solver, "ElmerSolver bulunamadı.")
        for connection, expected_axis_peak in (("A", 24.63), ("B", 702.7)):
            for frequency in (1, 100, 10000):
                with self.subTest(frequency=frequency, connection=connection), tempfile.TemporaryDirectory() as directory:
                    runs = Path(directory)
                    workspace = app.Workspace()
                    settings = {"frequency": frequency, "current": 1, "connection": connection}
                    with patch.object(app, "RUNS", runs):
                        workspace.solve("cw-ft-50", solver, settings, False)
                        status = workspace.status("cw-ft-50")
                    self.assertEqual(status["state"], "complete", status.get("log", status["message"]))
                    result = json.loads((runs / "cw-ft-50" / "result.json").read_text(encoding="utf-8"))
                    self.assertFalse(result["warnings"])
                    peak = max(value for _, value in result["axis"])
                    self.assertTrue(math.isclose(peak, expected_axis_peak, rel_tol=0.02), peak)
                    section = result["section"]
                    air = (-1 - section["z"]) * section["columns"]
                    self.assertTrue(any(value is not None for value in section["e"][:air]))
                    self.assertTrue(all(value is None for value in section["e"][air:]))
