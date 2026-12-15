"""Loopback-only Teams pilot. No desktop or terminal access."""
import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS people(id INTEGER PRIMARY KEY, name TEXT NOT NULL,
 token_hash TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members(project INTEGER REFERENCES projects(id),
 person INTEGER REFERENCES people(id), role TEXT NOT NULL CHECK(role IN ('manager','member')),
 PRIMARY KEY(project,person));
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects(id),
 title TEXT NOT NULL, assignee INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'working', branch TEXT NOT NULL DEFAULT '',
 revision TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT 'not_run',
 next_step TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
 FOREIGN KEY(project,assignee) REFERENCES members(project,person));
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES tasks(id),
 actor INTEGER NOT NULL REFERENCES people(id), action TEXT NOT NULL,
 recipient INTEGER NOT NULL REFERENCES people(id),
 occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
"""


class Reject(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code


class Store:
    def __init__(self, path):
        self.path = path
        with self.db() as con:
            con.executescript(SCHEMA)

    @contextmanager
    def db(self):
        con = sqlite3.connect(self.path, timeout=5)
        try:
            con.row_factory = sqlite3.Row
            con.execute("PRAGMA foreign_keys=ON")
            with con:
                yield con
        finally:
            con.close()

    def person(self, name):
        key = secrets.token_urlsafe(32)
        with self.db() as con:
            row = con.execute("INSERT INTO people(name,token_hash) VALUES (?,?)",
                              (label(name, 80), digest(key)))
            return row.lastrowid, key

    def project(self, name, manager):
        with self.db() as con:
            row = con.execute("INSERT INTO projects(name) VALUES (?)", (label(name, 100),))
            con.execute("INSERT INTO members VALUES (?,?,'manager')", (row.lastrowid, manager))
            return row.lastrowid

    def member(self, project, person):
        with self.db() as con:
            con.execute("INSERT INTO members VALUES (?,?,'member')", (project, person))

    def revoke(self, person):
        # Keep identity for past events but invalidate its credential.
        with self.db() as con:
            con.execute("UPDATE people SET token_hash=? WHERE id=?",
                        (digest(secrets.token_urlsafe(32)), person))

    def snapshot(self, con, person):
        projects = [dict(row) for row in con.execute(
            "SELECT p.id,p.name,m.role FROM projects p JOIN members m ON m.project=p.id "
            "WHERE m.person=? ORDER BY p.name,p.id", (person,))]
        for p in projects:
            pid = p["id"]
            p["people"] = [dict(r) for r in con.execute(
                "SELECT p.id,p.name FROM people p JOIN members m ON m.person=p.id "
                "WHERE m.project=? ORDER BY p.name,p.id", (pid,))]
            p["tasks"] = [dict(r) for r in con.execute(
                "SELECT t.*, (SELECT actor FROM events WHERE task=t.id AND action='offer' ORDER BY id DESC LIMIT 1) AS last_offer_by FROM tasks t WHERE project=? ORDER BY id DESC", (pid,))]
            p["events"] = [dict(r) for r in con.execute(
                "SELECT e.*,t.title FROM events e JOIN tasks t ON t.id=e.task "
                "WHERE t.project=? ORDER BY e.id DESC LIMIT 50", (pid,))]
        return {"person": person, "projects": projects}

    def request(self, token, data=None):
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE" if data is not None else "BEGIN")
            row = con.execute("SELECT id FROM people WHERE token_hash=?", (digest(token),)).fetchone()
            if row is None:
                raise Reject(401, "invalid_credential")
            person = row["id"]
            if data is None:
                return self.snapshot(con, person)
            pid = integer(data, "project")
            membership = con.execute("SELECT role FROM members WHERE project=? AND person=?",
                                     (pid, person)).fetchone()
            if membership is None:
                raise Reject(404, "project_not_found")
            action = data.get("action")
            if action == "create":
                check_fields(data, {"action", "project", "title"})
                task = con.execute("INSERT INTO tasks(project,title,assignee) VALUES (?,?,?)",
                                   (pid, label(data.get("title"), 120), person)).lastrowid
                recipient = person
            elif action in ("update", "offer", "accept", "cancel", "finish"):
                fields = {"action", "project", "task", "version"}
                if action in ("update", "offer"):
                    fields |= {"branch", "revision", "result", "next_step"}
                if action == "offer":
                    fields.add("recipient")
                check_fields(data, fields)
                task = integer(data, "task")
                current = con.execute("SELECT * FROM tasks WHERE project=? AND id=?", (pid, task)).fetchone()
                if current is None:
                    raise Reject(404, "task_not_found")
                recipient = current["assignee"]
                state = current["state"]
                # Pending ownership belongs to the recipient; only the offer's creator or
                # a project manager can withdraw, and only the named recipient can accept.
                if action == "cancel":
                    offer = con.execute("SELECT actor FROM events WHERE task=? AND action='offer' "
                                        "ORDER BY id DESC LIMIT 1", (task,)).fetchone()
                    if state != "pending" or offer is None:
                        raise Reject(409, "not_pending")
                    if person != offer["actor"] and membership["role"] != "manager":
                        raise Reject(403, "not_allowed")
                    recipient = offer["actor"]
                elif person != recipient:
                    raise Reject(403, "not_assigned")
                if integer(data, "version") != current["version"]:
                    raise Reject(409, "stale_version")
                if action in ("update", "offer"):
                    if state != "working":
                        raise Reject(409, "accept_first")
                    branch = label(data.get("branch"), 160)
                    revision = data.get("revision")
                    result = data.get("result")
                    step = label(data.get("next_step"), 500)
                    if not isinstance(revision, str) or not re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", revision):
                        raise Reject(400, "commit_required")
                    if result not in ("not_run", "passed", "failed", "blocked"):
                        raise Reject(400, "invalid_test_status")
                    if action == "offer":
                        recipient = integer(data, "recipient")
                        valid = con.execute("SELECT 1 FROM members WHERE project=? AND person=?",
                                            (pid, recipient)).fetchone()
                        if recipient == person or not valid:
                            raise Reject(400, "invalid_recipient")
                        state = "pending"
                    con.execute("UPDATE tasks SET branch=?,revision=?,result=?,next_step=? WHERE id=?",
                                (branch, revision, result, step, task))
                elif action == "finish":
                    if state != "working":
                        raise Reject(409, "not_working")
                    state = "done"
                else:
                    if state != "pending":
                        raise Reject(409, "not_pending")
                    state = "working"
                con.execute("UPDATE tasks SET assignee=?,state=?,version=version+1 WHERE id=?",
                            (recipient, state, task))
            else:
                raise Reject(400, "invalid_action")
            con.execute("INSERT INTO events(task,actor,action,recipient) VALUES (?,?,?,?)",
                        (task, person, action, recipient))
            return self.snapshot(con, person)


def check_fields(data, fields):
    if set(data) != fields:
        raise Reject(400, "unexpected_fields")


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def label(value, limit):
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit or any(ord(c) < 32 for c in value):
        raise Reject(400, "invalid_text")
    return value.strip()


def integer(data, key):
    value = data.get(key)
    if type(value) is not int or not 0 < value <= 2**53-1:
        raise Reject(400, "invalid_id")
    return value


def handler(store, web):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send_payload(self, status, content, mime):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'self'; style-src 'self'; "
                             "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
            self.end_headers()
            self.wfile.write(content)

        def reply(self, status, data):
            self.send_payload(status, json.dumps(data).encode(), "application/json; charset=utf-8")

        def do_GET(self):
            self.route(False)

        def do_POST(self):
            self.route(True)

        def route(self, writing):
            try:
                self.connection.settimeout(5)
                if self.headers.get("Transfer-Encoding") is not None:
                    raise Reject(400, "bad_request")
                if not writing and self.path in web:
                    content, mime = web[self.path]
                    self.send_payload(200, content, mime)
                    return
                if self.path != "/api/board":
                    raise Reject(404, "not_found")
                token = self.headers.get("Authorization", "")
                if not re.fullmatch(r"Bearer [A-Za-z0-9_-]{43}", token):
                    raise Reject(401, "invalid_credential")
                data = None
                if writing:
                    if self.headers.get("Content-Type") != "application/json":
                        raise Reject(415, "json_required")
                    sizes = self.headers.get_all("Content-Length", [])
                    if len(sizes) != 1 or not re.fullmatch(r"[0-9]{1,5}", sizes[0]):
                        raise Reject(400, "invalid_length")
                    size = int(sizes[0])
                    if not 0 < size <= 8192:
                        raise Reject(413, "body_too_large")
                    data = json.loads(self.rfile.read(size))
                    if not isinstance(data, dict):
                        raise Reject(400, "object_required")
                self.reply(200, store.request(token[7:], data))
            except Reject as err:
                self.reply(err.status, {"error": err.code})
            except (ValueError, RecursionError):
                self.reply(400, {"error": "invalid_json"})
            except sqlite3.OperationalError:
                self.reply(503, {"error": "storage_unavailable"})
            except (TimeoutError, ConnectionError):
                self.close_connection = True

    return Handler


def main():
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--db", required=True)
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("person").add_argument("name")
    project = commands.add_parser("project")
    project.add_argument("name")
    project.add_argument("manager", type=int)
    member = commands.add_parser("member")
    member.add_argument("project", type=int)
    member.add_argument("person", type=int)
    commands.add_parser("revoke").add_argument("person", type=int)
    serve = commands.add_parser("serve")
    serve.add_argument("--port", type=int, default=8765)
    a = cli.parse_args()
    s = Store(a.db)
    if a.command == "person":
        person, key = s.person(a.name)
        print(f"Person ID: {person}\nAccess key (shown once): {key}")
    elif a.command == "project":
        print(f"Project ID: {s.project(a.name, a.manager)}")
    elif a.command == "member":
        s.member(a.project, a.person)
    elif a.command == "revoke":
        s.revoke(a.person)
    else:
        base = Path(__file__).parent / ".local/web"
        index = base / "index.html"
        if not index.is_file():
            cli.error("Build the pilot dashboard first: npm run teams:build")
        files = {"/": (index.read_bytes(), "text/html; charset=utf-8")}
        for asset in (base / "assets").iterdir():
            if asset.is_file() and re.fullmatch(r"[A-Za-z0-9_-]+\.(js|css)", asset.name):
                mime = mimetypes.guess_type(asset.name)[0]
                # Keep the module MIME explicit across Python platforms.
                if asset.suffix == ".js":
                    mime = "text/javascript"
                files["/assets/" + asset.name] = (asset.read_bytes(), mime + "; charset=utf-8")
        with ThreadingHTTPServer(("127.0.0.1", a.port), handler(s, files)) as server:
            print(f"Teams pilot listening on loopback port {server.server_port}", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
