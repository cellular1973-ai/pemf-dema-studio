import json
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import app
import shared

CODE = "deneme2345"
CAT = {"length": 300, "height": 144, "coil": "ring-200"}


class SharedServerTests(unittest.TestCase):
    """Real HTTP server and queue. Only the Elmer step is replaced."""

    def setUp(self):
        self.gate = threading.Event()
        self.active = self.most_active = 0
        self.order = []
        test = self

        def solve(workspace, run_id, executable, settings, cat):
            test.active += 1
            test.most_active = max(test.most_active, test.active)
            test.order.append(settings["length"])
            folder = workspace.folder(run_id)
            folder.mkdir()
            workspace.set_status(run_id, "running", "Elmer alanı çözüyor.")
            test.gate.wait(10)
            test.active -= 1
            if settings["length"] == 599:
                raise OSError(r"C:\Users\gizli\solver.log")
            (folder / "result.json").write_text(json.dumps({"length": settings["length"]}), "utf-8")
            workspace.set_status(run_id, "complete", "Elmer çözümü tamamlandı.")

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        for target, name, value in ((app, "solver_path", lambda: Path("ElmerSolver")),
                                    (shared.SharedWorkspace, "solve", solve)):
            change = patch.object(target, name, value)
            change.start()
            self.addCleanup(change.stop)
        self.server = shared.make_server(0, CODE, self.folder)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.gate.set)

    def request(self, method, path, data=None, *, client="10.0.0.1", code=CODE, **headers):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        headers = {"Host": "ornek.trycloudflare.com", "CF-Connecting-IP": client, "X-Invite-Code": code, **headers}
        if data is not None:
            headers["Content-Type"] = "application/json"
        connection.request(method, path, None if data is None else json.dumps(data), headers)
        response = connection.getresponse()
        body = json.loads(response.read())
        connection.close()
        return response.status, body

    def finish(self, run_id):
        for _ in range(500):
            _, job = self.request("GET", f"/api/runs/{run_id}")
            if job["state"] in ("complete", "failed"):
                return job
            time.sleep(0.01)
        self.fail("Hesap bitmedi.")

    def test_users_wait_in_order_and_get_their_own_results(self):
        lengths = [200, 210, 220, 230]
        ids = [self.request("POST", "/api/cat-runs", {**CAT, "length": length}, client=f"10.0.0.{length}")[1]["id"]
               for length in lengths]
        self.assertIn("Önünüzde 3 hesap var", self.request("GET", f"/api/runs/{ids[3]}")[1]["message"])
        self.assertEqual(self.request("GET", f"/api/runs/{ids[3]}/result")[0], 404)
        self.gate.set()
        for run_id, length in zip(ids, lengths):
            self.assertEqual(self.finish(run_id)["state"], "complete")
            self.assertEqual(self.request("GET", f"/api/runs/{run_id}/result"), (200, {"length": length}))
            self.assertEqual(self.request("GET", f"/api/runs/{run_id}/log")[0], 404)
        self.assertEqual(self.order, lengths)
        self.assertEqual(self.most_active, 1)
        for _ in range(200):
            if not any(self.folder.iterdir()):
                break
            time.sleep(0.01)
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_code_origin_and_coil_runs_are_checked(self):
        status, body = self.request("POST", "/api/cat-runs", CAT, code="yanlis")
        self.assertEqual(status, 400)
        self.assertIn("Davet kodu", body["error"])
        self.assertEqual(self.request("POST", "/api/cat-runs", CAT, Origin="https://baska.example")[0], 403)
        coil = {"frequency": 100, "current": 1, "connection": "A"}
        self.assertIn("yalnızca kedi", self.request("POST", "/api/runs", coil)[1]["error"])
        self.assertEqual(self.request("POST", "/api/cat-runs", {**CAT, "length": 9999})[0], 400)
        self.assertEqual(self.order, [])
        self.assertEqual(self.request("POST", "/api/cat-runs", CAT, Origin="https://ornek.trycloudflare.com")[0], 202)
        self.assertEqual(self.request("GET", "/api/status")[1]["shared"], True)

    def test_guessing_the_code_is_limited(self):
        for _ in range(shared.MAX_WRONG_CODES_PER_HOUR):
            self.request("POST", "/api/cat-runs", CAT, code="yanlis")
        self.assertIn("Çok fazla", self.request("POST", "/api/cat-runs", CAT)[1]["error"])
        self.assertEqual(self.request("POST", "/api/cat-runs", CAT, client="10.0.0.2")[0], 202)

    def test_queue_and_hourly_limits(self):
        first = self.request("POST", "/api/cat-runs", CAT, client="ilk")[1]["id"]
        while self.request("GET", f"/api/runs/{first}")[1]["state"] == "queued":
            time.sleep(0.01)
        for number in range(shared.MAX_WAITING):
            client = f"kisi{number // shared.MAX_WAITING_PER_CLIENT}"
            self.assertEqual(self.request("POST", "/api/cat-runs", CAT, client=client)[0], 202)
        self.assertIn("bekleyen hesaplarınız", self.request("POST", "/api/cat-runs", CAT, client="kisi0")[1]["error"])
        self.assertIn("dolu", self.request("POST", "/api/cat-runs", CAT, client="son")[1]["error"])
        with patch.object(shared, "MAX_RUNS_PER_HOUR", 5):
            self.assertIn("Saatlik", self.request("POST", "/api/cat-runs", CAT, client="kisi0")[1]["error"])

    def test_failure_hides_local_paths_and_queue_continues(self):
        self.gate.set()
        bad = self.request("POST", "/api/cat-runs", {**CAT, "length": 599})[1]["id"]
        good = self.request("POST", "/api/cat-runs", CAT)[1]["id"]
        job = self.finish(bad)
        self.assertEqual(job["state"], "failed")
        self.assertNotIn("gizli", json.dumps(job))
        self.assertEqual(self.finish(good)["state"], "complete")

    def test_old_results_are_forgotten(self):
        self.gate.set()
        old = self.request("POST", "/api/cat-runs", CAT)[1]["id"]
        self.finish(old)
        self.server.workspace.jobs[old]["finished"] -= shared.KEEP_SECONDS + 1
        self.request("POST", "/api/cat-runs", CAT)
        self.assertEqual(self.request("GET", f"/api/runs/{old}")[0], 404)
        self.assertEqual(self.request("GET", f"/api/runs/{old}/result")[0], 404)


class LocalServerTests(unittest.TestCase):
    def test_personal_server_still_refuses_outside_addresses(self):
        server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        server.workspace = app.Workspace()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        for host, expected in ((f"127.0.0.1:{server.server_port}", 200), ("ornek.trycloudflare.com", 403)):
            connection = HTTPConnection("127.0.0.1", server.server_port, timeout=10)
            connection.request("GET", "/api/status", headers={"Host": host})
            self.assertEqual(connection.getresponse().status, expected)
            connection.close()


if __name__ == "__main__":
    unittest.main()
