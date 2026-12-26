"""Shared Elmer server for invited users. Start with python shared.py, then point a tunnel at the port."""

import argparse
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import app

DEFAULT_PORT = 8770
CODE_LETTERS = "abcdefghjkmnpqrstuvwxyz23456789"
MAX_WAITING = 20
MAX_WAITING_PER_CLIENT = 5
MAX_RUNS_PER_HOUR = 60
MAX_WRONG_CODES_PER_HOUR = 10
KEEP_SECONDS = 24 * 3600
KEEP_RESULTS = 300


class SharedWorkspace(app.Workspace):
    """Runs one case at a time in arrival order. Results stay in memory, solver files are deleted."""

    time_limit = 120
    creation_flags = app.Workspace.creation_flags | (subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 0)

    def __init__(self, directory):
        super().__init__()
        self.directory = Path(directory)
        self.changed = threading.Condition(self.lock)
        self.waiting = []
        self.results = {}
        self.history = {}
        threading.Thread(target=self.work, daemon=True).start()

    def folder(self, run_id):
        return self.directory / run_id

    def recent(self, kind, client, now):
        """Times of this client's events within the last hour. Call with the lock held."""
        for key in [key for key, times in self.history.items() if times[-1] < now - 3600]:
            del self.history[key]
        return [at for at in self.history.get((kind, client), []) if at >= now - 3600]

    def check_code(self, given, expected, client):
        now = time.time()
        with self.lock:
            wrong = self.recent("code", client, now)
            if len(wrong) >= MAX_WRONG_CODES_PER_HOUR:
                raise ValueError("Çok fazla yanlış davet kodu girildi. Bir saat sonra yeniden deneyin.")
            if not secrets.compare_digest(given.encode("utf-8"), expected.encode("utf-8")):
                self.history["code", client] = [*wrong, now]
                raise ValueError("Davet kodu geçerli değil. Kodu size bağlantıyı gönderen kişiden isteyin.")

    def start(self, settings, *, client):
        if app.solver_path() is None:
            raise ValueError("Elmer şu anda kullanılamıyor. Daha sonra yeniden deneyin.")
        now = time.time()
        with self.lock:
            runs = self.recent("run", client, now)
            if len(runs) >= MAX_RUNS_PER_HOUR:
                raise ValueError("Saatlik hesap sınırına ulaştınız. Daha sonra yeniden deneyin.")
            if sum(item[2] == client for item in self.waiting) >= MAX_WAITING_PER_CLIENT:
                raise ValueError("Sırada bekleyen hesaplarınız var. Bitmelerini bekleyin.")
            if len(self.waiting) >= MAX_WAITING:
                raise ValueError("Sıra şu anda dolu. Birkaç dakika sonra yeniden deneyin.")
            self.history["run", client] = [*runs, now]
            self.forget(now)
            run_id = uuid.uuid4().hex
            self.jobs[run_id] = {"state": "queued", "message": "Hesap sırada."}
            self.waiting.append((run_id, settings, client))
            self.changed.notify()
        return run_id

    def forget(self, now):
        """Drop finished cases that are old or beyond the count limit. Call with the lock held."""
        finished = [run_id for run_id, job in self.jobs.items() if "finished" in job]
        for index, run_id in enumerate(finished):
            if index < len(finished) - KEEP_RESULTS or self.jobs[run_id]["finished"] < now - KEEP_SECONDS:
                del self.jobs[run_id]
                self.results.pop(run_id, None)

    def work(self):
        while True:
            with self.changed:
                self.changed.wait_for(lambda: self.waiting)
                run_id, settings, _ = self.waiting.pop(0)
                self.jobs[run_id] = {"state": "running", "message": "Elmer hazırlanıyor."}
            try:
                executable = app.solver_path()
                if executable is None:
                    raise ValueError("ElmerSolver bulunamadı.")
                self.solve(run_id, executable, settings, True)
            except Exception as error:  # One bad case must not stop the queue.
                self.set_status(run_id, "failed", str(error))
            shutil.rmtree(self.folder(run_id), ignore_errors=True)

    def set_status(self, run_id, state, message):
        job = {"state": state, "message": message}
        result = None
        if state == "complete":
            result = (self.folder(run_id) / "result.json").read_bytes()
        elif state == "failed":
            # The original text can name folders on this computer, so it stays in this window.
            print(f"Hesap başarısız · {run_id} · {message}", flush=True)
            job["message"] = "Elmer hesabı tamamlanamadı. Ölçüleri değiştirip yeniden deneyin."
        if state in ("complete", "failed"):
            job["finished"] = time.time()
        with self.lock:
            if result is not None:
                self.results[run_id] = result
            self.jobs[run_id] = job

    def status(self, run_id):
        with self.lock:
            job = self.jobs.get(run_id)
            if job is None:
                return None
            if job["state"] == "queued":
                position = next(i for i, item in enumerate(self.waiting) if item[0] == run_id)
                ahead = position + any(other["state"] == "running" for other in self.jobs.values())
                return {"state": "queued", "message": f"Sıradasınız. Önünüzde {ahead} hesap var."}
            return {"state": job["state"], "message": job["message"]}

    def resource(self, run_id, name):
        with self.lock:
            return self.results.get(run_id) if name == "result.json" else None


class SharedHandler(app.Handler):
    timeout = 20

    def allowed_request(self):
        origin = self.headers.get("Origin")
        return origin is None or urlsplit(origin).netloc == self.headers.get("Host")

    def status_data(self):
        return {**super().status_data(), "shared": True}

    def start_run(self, settings, cat):
        # The server listens on 127.0.0.1 only, so this header can come only from the tunnel on this computer.
        client = self.headers.get("CF-Connecting-IP") or self.client_address[0]
        workspace = self.server.workspace
        workspace.check_code(self.headers.get("X-Invite-Code", ""), self.server.code, client)
        if not cat:
            raise ValueError("Bu sunucuda yalnızca kedi hesabı yapılır.")
        return workspace.start(settings, client=client)


def make_server(port, code, directory):
    server = ThreadingHTTPServer(("127.0.0.1", port), SharedHandler)
    server.code = code
    server.workspace = SharedWorkspace(directory)
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--code", help="Davet kodu, en az 8 karakter. Verilmezse her açılışta yenisi üretilir.")
    args = parser.parse_args()
    sys.stdout.reconfigure(errors="replace")  # A console code page must not stop the queue.
    code = args.code or "".join(secrets.choice(CODE_LETTERS) for _ in range(10))
    if len(code) < 8 or not code.isascii() or not code.isalnum():
        parser.error("Davet kodu en az 8 karakter olmalı, yalnızca İngilizce harf ve rakam içermelidir.")
    with tempfile.TemporaryDirectory(prefix="dema-shared-", ignore_cleanup_errors=True) as directory, \
            make_server(args.port, code, directory) as server:
        print(f"Ortak Elmer sunucusu · http://127.0.0.1:{server.server_port}/#davet={code}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
