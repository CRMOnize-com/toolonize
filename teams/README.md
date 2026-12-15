# ToolOnize Teams pilot

A standalone loopback-only prototype for handoffs and project activity. Not bundled with the desktop app.
It does not run, attach to, or record terminals, look up employees' locations, ingest source files, or message employees.
Git stays with the company's existing source host and permissions. A pilot operator binds a project to one HTTPS
repository. Handoff cards show the repo, branch, full commit ID, next step, manually reported test status, and optional
test evidence link. For ordinary GitHub repository URLs the card also links to the exact 40-character commit.
The server never fetches these links or verifies their contents. Keep repo and evidence links free of credentials,
queries and fragments.

Sending a handoff records the sender's claim that they pushed that commit. Only the named recipient can
confirm opening it under their own access and accept, or report that it won't open. Reporting a problem leaves
the handoff pending; the sender or project manager can withdraw it. Confirmation does not carry over to a different
branch or commit. Test evidence is labeled user-provided, not independently verified.

## Run on the pilot host

The server needs Python 3.10+ with its standard SQLite module. Build the dashboard once with the existing ToolOnize Node/Vite toolchain. No additional project dependencies or system services are installed.
Run these commands from the ToolOnize checkout using fictional accounts, and keep the database directory private.

```sh
npm ci
npm run teams:build
mkdir -m 700 -p teams/.local
python3 teams/server.py --db teams/.local/pilot.sqlite person "Demo Manager"
python3 teams/server.py --db teams/.local/pilot.sqlite person "Demo Developer"
python3 teams/server.py --db teams/.local/pilot.sqlite project "Demo Project" 1 --repository https://git.example.com/demo/project
python3 teams/server.py --db teams/.local/pilot.sqlite member 1 2
python3 teams/server.py --db teams/.local/pilot.sqlite serve --port 8765
```

Use the IDs actually returned if the database already exists. Stop old pilot processes and back up that pilot database
before switching versions. On startup SQLite adds the new columns without treating old handoffs as confirmed. For an
existing project without a link, bind it once with `python3 teams/server.py --db teams/.local/pilot.sqlite repository PROJECT_ID HTTPS_URL`.
A project pointing to the wrong repository should be recreated rather than silently relinked. Open the loopback address on the pilot host (default port 8765).
Use different browser windows or a logout/login to try the two access keys. Use the language selector for Arabic or English. Saving one form never silently discards edits in another, and finishing a task requires saving or discarding edits on that task first. Each key is shown only at creation, sent as a
bearer credential, and kept only in the page's memory. Give keys to individual pilot users out of band, never via a shared
document. To permanently invalidate a credential without deleting history:
`python3 teams/server.py --db teams/.local/pilot.sqlite revoke PERSON_ID`.
Back up through an SQLite-aware backup or after stopping the process. Stop the server before deleting its pilot database.

**This is not a production deployment guide.** No direct LAN/public binding, browser persistence, SSO, or real work data in
this prototype. A company rollout requires hardened serving, HTTPS, company identity, onboarding/offboarding, backup/restore
checks, data retention controls, access review, and a policy communicated to team members. Do not put credentials or private
logs in any task field. Project role enforcement is server-side; no device fingerprint or IP is added to activity.

```sh
python3 -B -m unittest discover -s teams -v
npm run teams:build
npm test -- teams/board.test.js
```
