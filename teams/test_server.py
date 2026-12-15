import concurrent.futures
import http.client
import json
import sqlite3
from pathlib import Path
import tempfile
import threading
import unittest

from server import Reject, SCHEMA, Store, ThreadingHTTPServer, handler


class BoardCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.sqlite"
        self.store = Store(self.path)
        self.owner, self.owner_key = self.store.person("Dev A")
        self.receiver, self.receiver_key = self.store.person("Dev B")
        self.outsider, self.outside_key = self.store.person("Dev C")
        self.p = self.store.project("Shared project", self.owner, "https://git.example.com/demo/quote")
        self.q = self.store.project("Separate project", self.outsider)
        self.store.member(self.p, self.receiver)
        data = self.store.request(self.owner_key, {"action": "create", "project": self.p, "title": "Demo task"})
        self.task = data["projects"][0]["tasks"][0]["id"]

    def invoke(self, key, action, version, **kw):
        return self.store.request(key, dict(action=action, project=self.p, task=self.task, version=version, **kw))

    def offer(self, recipient=None, **extra):
        return self.invoke(self.owner_key, "offer", 1, recipient=recipient or self.receiver,
                           **({"branch": "feature/example", "revision": "a"*40, "result": "passed",
                               "next_step": "Run smoke test", "test_url": "", "published": True} | extra))

    def rejects(self, status, fn):
        with self.assertRaises(Reject) as err:
            fn()
        self.assertEqual(err.exception.status, status)

    def test_offer_accept_persist_read_after_restart(self):
        self.offer(test_url="https://ci.example.com/runs/1")
        self.assertEqual(self.store.request(self.receiver_key)["projects"][0]["tasks"][0]["state"], "pending")
        self.invoke(self.receiver_key, "accept", 2, access_confirmed=True)
        p = Store(self.path).request(self.receiver_key)["projects"][0]
        self.assertEqual(p["tasks"][0]["assignee"], self.receiver)
        self.assertEqual(p["tasks"][0]["next_step"], "Run smoke test")
        self.assertEqual(p["repository_url"], "https://git.example.com/demo/quote")
        self.assertEqual(p["tasks"][0]["test_url"], "https://ci.example.com/runs/1")
        self.assertEqual(p["tasks"][0]["access_state"], "confirmed")
        self.assertEqual([e["action"] for e in p["events"]], ["accept", "offer", "create"])

    def test_access_bound_to_project_and_assignee(self):
        self.assertEqual([p["id"] for p in self.store.request(self.outside_key)["projects"]], [self.q])
        self.rejects(404, lambda: self.invoke(self.outside_key, "accept", 1, access_confirmed=True))
        self.rejects(403, lambda: self.invoke(self.receiver_key, "accept", 1, access_confirmed=True))
        self.rejects(400, lambda: self.offer(self.outsider))
        self.offer()
        self.rejects(403, lambda: self.invoke(self.owner_key, "accept", 2, access_confirmed=True))
        self.rejects(403, lambda: self.invoke(self.receiver_key, "cancel", 2))

    def test_cross_project_task_ids_never_resolve(self):
        self.store.member(self.q, self.owner)
        self.rejects(404, lambda: self.store.request(
            self.owner_key, {"action": "accept", "project": self.q, "task": self.task, "version": 1, "access_confirmed": True}))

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
                self.invoke(self.receiver_key, "accept", 2, access_confirmed=True)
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

    def test_missing_repo_blocks_offer_until_bound_once(self):
        unlinked = self.store.project("Unlinked", self.owner)
        self.store.member(unlinked, self.receiver)
        projects = self.store.request(self.owner_key, {"action": "create", "project": unlinked, "title": "New"})["projects"]
        [task] = next(p["tasks"] for p in projects if p["id"] == unlinked)
        offer = dict(action="offer", project=unlinked, task=task["id"], version=1,
                     branch="main", revision="b"*40, result="not_run", next_step="Continue",
                     recipient=self.receiver, test_url="", published=True)
        self.rejects(409, lambda: self.store.request(self.owner_key, offer))
        self.store.repository(unlinked, "https://git.example.com/demo/project")
        self.rejects(409, lambda: self.store.repository(unlinked, "https://git.example.com/demo/other"))
        self.store.request(self.owner_key, offer)

    def test_empty_or_unsafe_links_are_not_treated_as_proof(self):
        for bad in ("http://git.example.com/a", "https://user:token@git.example.com/a",
                    "https://git.example.com/a?token=secret", "file:///demo", "https://git.example.com/a#x",
                    "https://git.example.com\\evil.example.com/a"):
            with self.subTest(link=bad):
                self.rejects(400, lambda: self.store.project("Bad", self.owner, bad))
                self.rejects(400, lambda: self.offer(test_url=bad))
        self.rejects(400, lambda: self.offer(published=False))
        p = self.offer()["projects"][0]
        self.assertEqual(p["tasks"][0]["access_state"], "unconfirmed")

    def test_block_and_accept_use_separate_explicit_actions(self):
        self.offer()
        self.rejects(403, lambda: self.invoke(self.owner_key, "report_blocked", 2))
        self.rejects(400, lambda: self.invoke(self.receiver_key, "accept", 2, access_confirmed=False))
        p = self.invoke(self.receiver_key, "report_blocked", 2)["projects"][0]
        self.assertEqual(p["tasks"][0]["state"], "pending")
        self.assertEqual(p["tasks"][0]["access_state"], "blocked")
        self.assertEqual(p["events"][0]["action"], "report_blocked")
        self.rejects(409, lambda: self.invoke(self.receiver_key, "report_blocked", 3))
        self.rejects(409, lambda: self.invoke(self.receiver_key, "accept", 2, access_confirmed=True))
        p = self.invoke(self.receiver_key, "accept", 3, access_confirmed=True)["projects"][0]
        self.assertEqual(p["tasks"][0]["access_state"], "confirmed")
        fields = dict(branch="feature/example", revision="a"*40, result="passed",
                      next_step="Follow-up", test_url="")
        same = self.invoke(self.receiver_key, "update", 4, **fields)["projects"][0]
        self.assertEqual(same["tasks"][0]["access_state"], "confirmed")
        fields["revision"] = "b"*40
        new = self.invoke(self.receiver_key, "update", 5, **fields)["projects"][0]
        self.assertEqual(new["tasks"][0]["access_state"], "unconfirmed")

    def test_previous_pilot_db_migrates_without_inventing_confirmation(self):
        path = self.path.with_name("legacy.sqlite")
        legacy = SCHEMA.replace(",\n repository_url TEXT NOT NULL DEFAULT ''", "")
        legacy = legacy.replace(" test_url TEXT NOT NULL DEFAULT '',\n", "")
        legacy = legacy.replace(
            " access_state TEXT NOT NULL DEFAULT 'unconfirmed' CHECK(access_state IN ('unconfirmed','blocked','confirmed')),\n", ""
        )
        with sqlite3.connect(path) as con:
            con.executescript(legacy)
            con.execute("INSERT INTO people VALUES (1,'Old Dev','hash')")
            con.execute("INSERT INTO projects VALUES (1,'Old Project')")
            con.execute("INSERT INTO members VALUES (1,1,'manager')")
            con.execute("INSERT INTO tasks(id,project,title,assignee,state) VALUES (1,1,'Old Offer',1,'pending')")
        for _ in range(2):
            s = Store(path)
            with s.db() as con:
                p = s.snapshot(con, 1)["projects"][0]
                self.assertEqual(p["repository_url"], "")
                self.assertEqual(p["tasks"][0]["title"], "Old Offer")
                self.assertEqual(p["tasks"][0]["access_state"], "unconfirmed")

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
