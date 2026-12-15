# ToolOnize Teams pilot

A standalone loopback-only prototype for handoffs and project activity. Not bundled with the desktop app.
It does not run, attach to, or record terminals, look up employees' locations, ingest source files, or message employees.
Git stays with the company's existing source host and permissions. The dashboard shows the assigned colleague, status, shared
branch, full commit ID, manually reported test status, next step, and timestamped board activity. It does not verify that
the commit was pushed, what tests actually ran, or whether a colleague is online. The sender confirms commit access in the UI
before offering a handoff. The recipient accepts before editing; the offer author or project manager can withdraw a pending offer.

## Run on the pilot host

The server needs Python 3.10+ with its standard SQLite module. Build the dashboard once with the existing ToolOnize Node/Vite toolchain. No additional project dependencies or system services are installed.
Run these commands from the ToolOnize checkout using fictional accounts, and keep the database directory private.

```sh
npm ci
npm run teams:build
mkdir -m 700 -p teams/.local
python3 teams/server.py --db teams/.local/pilot.sqlite person "Demo Manager"
python3 teams/server.py --db teams/.local/pilot.sqlite person "Demo Developer"
python3 teams/server.py --db teams/.local/pilot.sqlite project "Demo Project" 1
python3 teams/server.py --db teams/.local/pilot.sqlite member 1 2
python3 teams/server.py --db teams/.local/pilot.sqlite serve --port 8765
```

Use the IDs actually returned if the database already exists. Open the loopback address on the pilot host (default port 8765).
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
