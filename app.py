"""Local PEMF / DEMA workspace. Start with python app.py."""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import uuid
import webbrowser
import zipfile
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from cat_field import cat_settings, prepare_case, read_map
from results import read_result, write_result

ROOT = Path(__file__).resolve().parent
MODEL = ROOT / "model"
RUNS = ROOT / "runs"
MIN_FREQUENCY_HZ = 1
MAX_FREQUENCY_HZ = 10_000
DEFAULT_PORT = 8765
APPLICATION = "PEMF / DEMA Studio"
if (ROOT / ".deps").is_dir():
    sys.path.insert(0, str(ROOT / ".deps"))


def solver_path():
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    home = os.environ.get("ELMER_HOME")
    candidates = [os.environ.get("PEMF_ELMER_SOLVER"), shutil.which("ElmerSolver")]
    if home:
        candidates.extend(str(Path(home) / "bin" / name) for name in ("ElmerSolver", "ElmerSolver.exe"))
    if os.name == "nt":
        candidates.append(str(local / "fem-tools/elmer/ElmerFEM-nogui-nompi-Windows-AMD64/bin/ElmerSolver.exe"))
    return next((Path(path).resolve() for path in candidates if path and Path(path).is_file()), None)


def settings_from(data):
    if not isinstance(data, dict):
        raise ValueError("Çözüm ayarları bir nesne olmalıdır.")
    frequency, current, connection = (data.get(key) for key in ("frequency", "current", "connection"))
    for value, low, high, label in (
        (frequency, MIN_FREQUENCY_HZ, MAX_FREQUENCY_HZ, "Frekans (Hz)"),
        (current, 0.01, 10, "Tepe akımı (A)"),
    ):
        if type(value) not in (float, int) or not low <= value <= high:
            raise ValueError(f"{label} {low:g} ile {high:g} arasında olmalıdır.")
    if connection not in ("A", "B"):
        raise ValueError("Sarım bağlantısını A veya B olarak seçin.")
    return {"frequency": frequency, "current": current, "connection": connection}


def make_sif(settings):
    text = (MODEL / "torus.sif").read_text(encoding="utf-8")
    source_sigma = "CW_FT_50_SOURCE_CONDUCTIVITY"
    if text.count(source_sigma) != 1:
        raise ValueError("Elmer şablonunda tek bir bobin kaynak iletkenliği bekleniyordu.")
    text = text.replace(source_sigma, f"{1e-4 / settings['frequency']:.12g}")
    # The archived SIF contains angular frequency in two separate solver sections.
    omega = f"{math.tau * settings['frequency']:.12g}"
    text, count = re.subn(r"(?m)^(\s*Angular Frequency = )[^\n]+", rf"\g<1>{omega}", text)
    if count != 2:
        raise ValueError("Elmer şablonunda iki açısal frekans satırı bekleniyordu.")
    current = settings["current"]
    currents = iter((current, -current if settings["connection"] == "B" else current))
    text, count = re.subn(
        r"(?m)^(\s*Desired Coil Current = Real )[^\n]+",
        lambda match: f"{match[1]}{next(currents):.12g}",
        text,
    )
    if count != 2:
        raise ValueError("Elmer şablonunda iki sarım akımı bekleniyordu.")
    return text


class Workspace:
    time_limit = 1800
    creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

    def __init__(self):
        self.lock = threading.Lock()
        self.jobs = {}

    def start(self, settings, *, cat=False):
        executable = solver_path()
        if executable is None:
            raise ValueError("ElmerSolver bulunamadı. Kurulumu veya PEMF_ELMER_SOLVER ayarını kontrol edin.")
        if not cat:
            try:
                import numpy
                from vtkmodules.vtkIOXML import vtkXMLUnstructuredGridReader
            except ImportError as error:
                raise ValueError("Kesit oluşturmak için NumPy ve VTK kurulmalıdır.") from error
        with self.lock:
            if any(job["state"] == "running" for job in self.jobs.values()):
                raise ValueError("Bir çözüm zaten çalışıyor.")
            run_id = uuid.uuid4().hex
            self.jobs[run_id] = {"state": "running", "message": "Elmer hazırlanıyor."}
        threading.Thread(target=self.solve, args=(run_id, executable, settings, cat), daemon=True).start()
        return run_id

    def folder(self, run_id):
        return RUNS / run_id

    def set_status(self, run_id, state, message):
        with self.lock:
            self.jobs[run_id] = {"state": state, "message": message}

    def solve(self, run_id, executable, settings, cat):
        folder = self.folder(run_id)
        try:
            folder.mkdir(parents=True)
            # Resolve model paths relative to the isolated working directory.
            if cat:
                axes = prepare_case(folder, MODEL / "cat-ring.sif", settings)
            else:
                with zipfile.ZipFile(MODEL / "mesh.zip") as mesh:
                    mesh.extractall(folder)
                (folder / "results").mkdir()
                (folder / "torus.sif").write_text(make_sif(settings), encoding="utf-8")
            env = os.environ.copy()
            env.setdefault("ELMER_HOME", str(executable.parent.parent))
            env["PATH"] = str(executable.parent) + os.pathsep + env.get("PATH", "")
            env.setdefault("OMP_NUM_THREADS", "1")
            self.set_status(run_id, "running", "Elmer alanı çözüyor.")
            with (folder / "solver.log").open("wb") as log:
                process = subprocess.run(
                    [str(executable), "cat-ring.sif" if cat else "torus.sif"], cwd=folder, env=env,
                    stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                    timeout=self.time_limit, check=False,
                    creationflags=self.creation_flags,
                )
            log_text = (folder / "solver.log").read_text(encoding="utf-8", errors="replace")
            if process.returncode != 0 or "Elmer Solver: ALL DONE" not in log_text:
                if re.search(r"(?:did not converge|failed to converge|not converged)", log_text, re.I):
                    raise ValueError("Elmer yakınsama ölçütüne ulaşamadı. Ayrıntılar çalışma günlüğünde.")
                raise ValueError(f"Elmer çözümü tamamlayamadı (çıkış kodu {process.returncode}).")
            self.set_status(run_id, "running", "Alan kesitleri hazırlanıyor.")
            result = (read_map(folder / "results", axes, settings) if cat else
                      read_result(folder / "results", settings=settings, label="Yeni Elmer çözümü"))
            result["warnings"] = [
                line.strip() for line in log_text.splitlines()
                if re.search(r"warning.*(?:converg|residual)", line, re.I)
            ][:12]
            write_result(folder / "result.json", result)
            write_result(folder / "settings.json", settings)
            self.set_status(run_id, "complete", "Elmer çözümü tamamlandı.")
        except subprocess.TimeoutExpired:
            self.set_status(run_id, "failed", f"Elmer {self.time_limit // 60} dakikalık çalışma sınırına ulaştı. Son işlem ayrıntıları çalışma günlüğünde.")
        except (OSError, ValueError, KeyError, StopIteration, RuntimeError, subprocess.SubprocessError) as error:
            self.set_status(run_id, "failed", str(error) or "Elmer sonuç dosyası bulunamadı.")

    def status(self, run_id):
        with self.lock:
            job = self.jobs.get(run_id)
        if job is None:
            return None
        log = self.folder(run_id) / "solver.log"
        if log.is_file():
            with log.open("rb") as stream:
                stream.seek(max(log.stat().st_size - 3500, 0))
                job = {**job, "log": stream.read().decode("utf-8", errors="replace")}
        return job

    def resource(self, run_id, name):
        target = self.folder(run_id) / name
        return target.read_bytes() if target.is_file() else None


class Handler(BaseHTTPRequestHandler):
    assets = {
        "/": (ROOT / "web/index.html", "text/html; charset=utf-8"),
        "/style.css": (ROOT / "web/style.css", "text/css; charset=utf-8"),
        "/workspace.js": (ROOT / "web/workspace.js", "text/javascript; charset=utf-8"),
        "/waveforms.js": (ROOT / "web/waveforms.js", "text/javascript; charset=utf-8"),
        "/cat-model.js": (ROOT / "web/cat-model.js", "text/javascript; charset=utf-8"),
        "/cat-photo.js": (ROOT / "web/cat-photo.js", "text/javascript; charset=utf-8"),
        "/voxel.js": (ROOT / "web/voxel.js", "text/javascript; charset=utf-8"),
        "/cat-scene.mjs": (ROOT / "web/cat-scene.mjs", "text/javascript; charset=utf-8"),
        "/coil-field.mjs": (ROOT / "web/coil-field.mjs", "text/javascript; charset=utf-8"),
        "/examples.mjs": (ROOT / "web/examples.mjs", "text/javascript; charset=utf-8"),
        "/cat-figure.mjs": (ROOT / "web/cat-figure.mjs", "text/javascript; charset=utf-8"),
        "/cat-play.mjs": (ROOT / "web/cat-play.mjs", "text/javascript; charset=utf-8"),
        "/field-puzzle.mjs": (ROOT / "web/field-puzzle.mjs", "text/javascript; charset=utf-8"),
        "/puzzle-cat.mjs": (ROOT / "web/puzzle-cat.mjs", "text/javascript; charset=utf-8"),
        "/puzzle-play.mjs": (ROOT / "web/puzzle-play.mjs", "text/javascript; charset=utf-8"),
        "/nifti.mjs": (ROOT / "web/nifti.mjs", "text/javascript; charset=utf-8"),
        "/voxel-worker.mjs": (ROOT / "web/voxel-worker.mjs", "text/javascript; charset=utf-8"),
        "/model/CatSpine3_predicted.nii.gz": (MODEL / "sparc/CatSpine3_predicted.nii.gz", "application/gzip"),
        "/cat-hero.webp": (ROOT / "web/cat-hero.webp", "image/webp"),
        "/cat-room.webp": (ROOT / "web/cat-room.webp", "image/webp"),
        "/api/cabinet": (MODEL / "cabinet.json", "application/json"),
        "/api/cat-model": (MODEL / "cat-sphinx.json", "application/json"),
        "/api/reference": (MODEL / "reference.json", "application/json"),
        "/api/geometry": (MODEL / "geometry.json", "application/json"),
    }

    def send_data(self, status, content_type, payload):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(payload)

    def send_json(self, status, data):
        self.send_data(status, "application/json; charset=utf-8", json.dumps(data, ensure_ascii=False).encode("utf-8"))

    def allowed_request(self):
        origin = f"127.0.0.1:{self.server.server_port}"
        return self.headers.get("Host") == origin and self.headers.get("Origin") in (None, f"http://{origin}")

    def status_data(self):
        return {"application": APPLICATION, "solver": solver_path() is not None}

    def start_run(self, settings, cat):
        return self.server.workspace.start(settings, cat=cat)

    def do_GET(self):
        if not self.allowed_request():
            return self.send_json(403, {"error": "Bu çalışma alanı yalnızca yerel bağlantı kabul eder."})
        path = urlsplit(self.path).path
        if path == "/api/status":
            return self.send_json(200, self.status_data())
        match = re.fullmatch(r"/api/runs/([a-f0-9]{32})(/result|/log)?", path)
        if match:
            run_id, resource = match.groups()
            if resource is None:
                job = self.server.workspace.status(run_id)
                if job:
                    return self.send_json(200, job)
            else:
                name = "result.json" if resource == "/result" else "solver.log"
                payload = self.server.workspace.resource(run_id, name)
                if payload is not None:
                    mime = "application/json" if resource == "/result" else "text/plain; charset=utf-8"
                    return self.send_data(200, mime, payload)
        asset = self.assets.get(path)
        if asset and asset[0].is_file():
            return self.send_data(200, asset[1], asset[0].read_bytes())
        self.send_json(404, {"error": "Dosya bulunamadı."})

    def do_POST(self):
        if not self.allowed_request():
            return self.send_json(403, {"error": "Bu çalışma alanı yalnızca yerel bağlantı kabul eder."})
        if self.path not in ("/api/runs", "/api/cat-runs"):
            return self.send_json(404, {"error": "İşlem bulunamadı."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4096 or self.headers.get_content_type() != "application/json":
                raise ValueError("Geçerli çözüm ayarları girin.")
            data = json.loads(self.rfile.read(size))
            cat = self.path == "/api/cat-runs"
            settings = cat_settings(data) if cat else settings_from(data)
            run_id = self.start_run(settings, cat)
        except (UnicodeError, ValueError) as error:
            return self.send_json(400, {"error": str(error)})
        self.send_json(202, {"id": run_id})

    def log_message(self, format, *args):
        pass


def workspace_is_running(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        connection.request("GET", "/api/status")
        response = connection.getresponse()
        return response.status == 200 and json.loads(response.read(4096)).get("application") == APPLICATION
    except (OSError, HTTPException, ValueError, AttributeError):
        return False
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    port = DEFAULT_PORT if args.port is None else args.port
    if port and workspace_is_running(port):
        url = f"http://127.0.0.1:{port}"
        print(f"PEMF / DEMA çalışma alanı · {url}", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        return
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError:
        if args.port is not None:
            raise
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    with server:
        server.workspace = Workspace()
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"PEMF / DEMA çalışma alanı · {url}", flush=True)
        if not args.no_browser:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
