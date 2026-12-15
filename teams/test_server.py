import concurrent.futures
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest

from server import Reject, Store, ThreadingHTTPServer, handler


class BoardCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.sqlite"
        self.store = Store(self.path)
        self.owner, self.owner_key = self.store.person("Dev A")
        self.receiver, self.receiver_key = self.store.person("Dev B")
        self.outsider, self.outside_key = self.store.person("Dev C")
        self.p = self.store.project("Shared project", self.owner)
        self.q = self.store.project("Separate project", self.outsider)
        self.store.member(self.p, self.receiver)
        data = self.store.request(self.owner_key, {"action": "create", "project": self.p, "title": "Demo task"})
        self.task = data["projects"][0]["tasks"][0]["id"]

    def invoke(self, key, action, version, **kw):
        return self.store.request(key, dict(action=action, project=self.p, task=self.task, version=version, **kw))

    def offer(self, recipient=None, **extra):
        return self.invoke(self.owner_key, "offer", 1, recipient=recipient or self.receiver,
                           branch="feature/example", revision="a"*40, result="passed", next_step="Run smoke test", **extra)

    def rejects(self, status, fn):
        with self.assertRaises(Reject) as err:
            fn()
        self.assertEqual(err.exception.status, status)

    def test_offer_accept_persist_read_after_restart(self):
        self.offer()
        self.assertEqual(self.store.request(self.receiver_key)["projects"][0]["tasks"][0]["state"], "pending")
        self.invoke(self.receiver_key, "accept", 2)
        p = Store(self.path).request(self.receiver_key)["projects"][0]
        self.assertEqual(p["tasks"][0]["assignee"], self.receiver)
        self.assertEqual(p["tasks"][0]["next_step"], "Run smoke test")
        self.assertEqual([e["action"] for e in p["events"]], ["accept", "offer", "create"])

    def test_access_bound_to_project_and_assignee(self):
        self.assertEqual([p["id"] for p in self.store.request(self.outside_key)["projects"]], [self.q])
        self.rejects(404, lambda: self.invoke(self.outside_key, "accept", 1))
        self.rejects(403, lambda: self.invoke(self.receiver_key, "accept", 1))
        self.rejects(400, lambda: self.offer(self.outsider))
        self.offer()
        self.rejects(403, lambda: self.invoke(self.owner_key, "accept", 2))
        self.rejects(403, lambda: self.invoke(self.receiver_key, "cancel", 2))

    def test_cross_project_task_ids_never_resolve(self):
        self.store.member(self.q, self.owner)
        self.rejects(404, lambda: self.store.request(
            self.owner_key, {"action": "accept", "project": self.q, "task": self.task, "version": 1}))

    def test_revoke_and_hash_at_rest(self):
        self.assertNotIn(self.owner_key.encode(), self.path.read_bytes())
        self.store.revoke(self.owner)
        self.rejects(401, lambda: self.store.request(self.owner_key))

    def test_extra_fields_fail_and_do_not_persist(self):
        self.rejects(400, lambda: self.offer(terminal_output="data-not-accepted"))
        self.assertEqual(len(self.store.request(self.owner_key)["projects"][0]["events"]), 1)

    def test_cancel_returns_task_after_stale_check(self):
        self.offer()
        self.rejects(409, lambda: self.invoke(self.owner_key, "cancel", 1))
        p = self.invoke(self.owner_key, "cancel", 2)["projects"][0]
        self.assertEqual(p["tasks"][0]["assignee"], self.owner)
        self.assertEqual(p["tasks"][0]["state"], "working")

    def test_double_accept_is_atomic(self):
        self.offer()

        def accept():
            try:
                self.invoke(self.receiver_key, "accept", 2)
                return 200
            except Reject as err:
                return err.status

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(lambda _: accept(), range(2))), [200, 409])

    def test_finish_by_assignee_is_audited(self):
        self.rejects(403, lambda: self.invoke(self.receiver_key, "finish", 1))
        p = self.invoke(self.owner_key, "finish", 1)["projects"][0]
        self.assertEqual(p["tasks"][0]["state"], "done")
        self.assertEqual(p["events"][0]["action"], "finish")

    def test_http_contract(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), handler(self.store, {"/": (b"pilot", "text/html")})) as server:
            worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
            worker.start()
            try:
                con = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                def call(method, path, key=None, body=None):
                    headers = {"Content-Type": "application/json"}
                    if key:
                        headers["Authorization"] = "Bearer " + key
                    con.request(method, path, body, headers)
                    response = con.getresponse()
                    return response.status, dict(response.getheaders()), response.read()
                status, headers, content = call("GET", "/")
                self.assertEqual((status, content), (200, b"pilot"))
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
                self.assertEqual(call("GET", "/api/board")[0], 401)
                self.assertEqual(call("POST", "/api/board", self.owner_key, "{")[0], 400)
                self.assertEqual(call("POST", "/api/board", self.owner_key, "x" * 9000)[0], 413)
                status, _, content = call("GET", "/api/board", self.owner_key)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(content)["projects"][0]["id"], self.p)
                con.close()
            finally:
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    unittest.main()
