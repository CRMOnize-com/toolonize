import { language, setLanguage, t, tk } from "../src/i18n";
const by = (id) => document.getElementById(id);
const board = by("board");
const notice = by("notice");
const signin = by("signin");
const languageButtons = [...by("language").querySelectorAll("button[data-language]")];
let key = "";
let session = 0;
let busy = false;
let latest = null;
const statusName = {
  not_run: tk("Not run"),
  passed: tk("Passed"),
  failed: tk("Failed"),
  blocked: tk("Blocked"),
};
const actionName = {
  create: tk("Created task"),
  update: tk("Updated context"),
  offer: tk("Offered handoff to"),
  accept: tk("Accepted handoff"),
  cancel: tk("Cancelled handoff"),
  finish: tk("Finished task"),
  report_blocked: tk("Reported inaccessible commit"),
};
const errors = {
  invalid_credential: tk("The access key is invalid."),
  stale_version: tk("The task changed elsewhere. Refresh the board before editing."),
  commit_required: tk("Enter the full commit ID."),
  invalid_recipient: tk("Choose a colleague in this project."),
  not_assigned: tk("This task is not assigned to you."),
  not_allowed: tk("You cannot perform this action."),
  invalid_text: tk("Complete the required fields."),
  invalid_https_link: tk("Enter an HTTPS link without credentials, a query, or a fragment."),
  repository_required: tk("Set a repository link for this project before handing off."),
  published_confirmation_required: tk("Confirm that you pushed this commit."),
  access_confirmation_required: tk("Confirm you opened the exact commit before accepting."),
};
function el(tag, value, parent) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (parent) parent.append(node);
  return node;
}
function link(parent, url, title) {
  if (!url || !/^https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(\/[A-Za-z0-9._~%/-]*)?$/.test(url))
    return;
  const anchor = el("a", title, parent);
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
}

const accessLabel = {
  confirmed: tk("Recipient confirmed access to this commit"),
  blocked: tk("Recipient reported they could not open this commit"),
  unconfirmed: tk("Recipient has not confirmed access"),
};

function button(title, parent, run) {
  const node = el("button", title, parent);
  node.type = "button";
  node.addEventListener("click", run);
  return node;
}
function input(parent, title, name, value, max) {
  const label = el("label", title, parent);
  const node = el("input", "", label);
  node.name = name;
  node.value = value;
  node.maxLength = max;
  node.required = true;
  return node;
}
function select(parent, title, name, choices, value) {
  const node = el("select", "", el("label", title, parent));
  node.name = name;
  for (const [id, title] of choices) {
    const option = el("option", title, node);
    option.value = id;
  }
  if (value !== undefined) node.value = value;
  return node;
}
function reset() {
  session += 1;
  busy = false;
  key = "";
  latest = null;
  board.replaceChildren();
  board.inert = false;
  for (const button of languageButtons) button.disabled = false;
  signin.reset();
  signin.hidden = false;
  by("logout").hidden = true;
}
const baselines = new WeakMap();
const fingerprint = (form) => JSON.stringify([...new FormData(form)]);
function track(form) {
  baselines.set(form, fingerprint(form));
}
function dirty(form) {
  return baselines.has(form) && baselines.get(form) !== fingerprint(form);
}
function hasDirty(except) {
  return [...board.querySelectorAll("form")].some((form) => form !== except && dirty(form));
}
function renderLabels() {
  for (const node of document.querySelectorAll("[data-label]"))
    node.textContent = t(node.dataset.label);
  by("language").setAttribute("aria-label", t("Board language"));
  for (const button of languageButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.language === language()));
  }
}
async function request(data, success = "", sourceForm) {
  if (busy) return;
  if (
    hasDirty(sourceForm) &&
    !window.confirm(t("Other forms have unsaved changes. Discard them and continue?"))
  )
    return;
  busy = true;
  board.inert = true;
  for (const button of languageButtons) button.disabled = true;
  const epoch = session;
  notice.textContent = t("Loading\u2026");
  try {
    const response = await fetch("/api/board", {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        ...(data ? { "Content-Type": "application/json" } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
      redirect: "error",
    });
    const out = await response.json();
    if (epoch !== session) return;
    if (!response.ok) {
      if (response.status === 401) reset();
      notice.textContent =
        (Object.hasOwn(errors, out.error) ? t(errors[out.error]) : null) ||
        t("The action did not complete. Refresh and try again.");
      return;
    }
    signin.hidden = true;
    by("logout").hidden = false;
    latest = out;
    render(out);
    notice.textContent = success;
  } catch {
    if (epoch === session) notice.textContent = t("Could not reach the server. Try again.");
  } finally {
    if (epoch === session) {
      busy = false;
      board.inert = false;
      for (const button of languageButtons) button.disabled = false;
    }
  }
}
function render({ person, projects }) {
  board.replaceChildren();
  button(t("Refresh board"), board, () => request());
  if (!projects.length) el("p", t("There are no projects available for this account."), board);
  for (const p of projects) {
    const section = el("section", "", board);
    el("h2", p.name, section);
    const names = new Map(p.people.map((m) => [m.id, m.name]));
    const create = el("form", "", section);
    input(create, t("New task"), "title", "", 120);
    el("button", t("Add task"), create);
    track(create);
    create.addEventListener("submit", (e) => {
      e.preventDefault();
      request(
        { action: "create", project: p.id, title: create.elements.title.value },
        t("Task added."),
        create
      );
    });
    if (!p.tasks.length) el("p", t("There are no tasks in this project yet."), section);
    for (const task of p.tasks) {
      const card = el("article", "", section);
      el("h3", task.title, card);
      el(
        "p",
        t(
          task.state === "done"
            ? tk("Finished by: {name}")
            : task.state === "pending"
              ? tk("Waiting for acceptance: {name}")
              : tk("Assigned to: {name}"),
          { name: names.get(task.assignee) }
        ),
        card
      );
      if (task.revision) {
        const summary = el("dl", "", card);
        el("dt", t("Code repository"), summary);
        const repository = el("dd", "", summary);
        if (p.repository_url) link(repository, p.repository_url, t("Open repository"));
        else repository.textContent = t("No repository linked");
        const github = p.repository_url?.match(
          /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)\/?$/i
        );
        if (github && /^[a-f0-9]{40}$/.test(task.revision)) {
          const repo = github[1].replace(/\.git$/i, "");
          link(
            el("dd", "", summary),
            "https://github.com/" + repo + "/commit/" + task.revision,
            t("Open exact commit on GitHub")
          );
        }
        el("dt", t("Commit access"), summary);
        el("dd", t(accessLabel[task.access_state] || accessLabel.unconfirmed), summary);
        if (task.state === "pending")
          el("dd", t("Push reported by sender; not checked by ToolOnize."), summary);
        if (task.test_url) {
          el("dt", t("Test evidence (user-provided)"), summary);
          link(el("dd", "", summary), task.test_url, t("Open test evidence"));
        }
        for (const [title, value, ltr] of [
          [t("Branch"), task.branch, true],
          [t("Latest commit"), task.revision, true],
          [t("Test status (reported manually)"), t(statusName[task.result])],
          [t("Next step"), task.next_step],
        ]) {
          el("dt", title, summary);
          if (ltr) el("bdi", value, el("dd", "", summary)).dir = "ltr";
          else el("dd", value, summary);
        }
      }
      const send = (action, extra = {}, message = "", sourceForm) =>
        request(
          {
            action,
            project: p.id,
            task: task.id,
            version: task.version,
            ...extra,
          },
          message,
          sourceForm
        );
      if (task.state === "pending") {
        if (task.assignee === person) {
          const review = el("form", "", card);
          const label = el("label", "", review);
          const checked = el("input", "", label);
          checked.type = "checkbox";
          checked.name = "access_confirmed";
          checked.required = true;
          label.append(t("I opened this exact commit using my own access."));
          const accept = el("button", t("Accept handoff"), review);
          accept.disabled = !p.repository_url;
          review.addEventListener("submit", (event) => {
            event.preventDefault();
            if (checked.checked)
              send("accept", { access_confirmed: true }, t("Handoff accepted."), review);
          });
          if (task.access_state !== "blocked") {
            button(t("I cannot open this commit"), card, () =>
              send(
                "report_blocked",
                {},
                t("Access problem recorded. The handoff is still pending.")
              )
            );
          }
          if (!p.repository_url) el("p", t("No repository linked"), card);
        }
        if (p.role === "manager" || task.last_offer_by === person) {
          button(t("Withdraw handoff"), card, () => send("cancel", {}, t("Handoff withdrawn.")));
        }
      } else if (task.state === "working" && task.assignee === person) {
        button(t("Finish task"), card, () => {
          if (dirty(form)) {
            notice.textContent = t("Save or discard this task's edits before finishing.");
            return;
          }
          send("finish", {}, t("Task finished."));
        });
        const form = el("form", "", card);
        const grid = el("div", "", form);
        grid.className = "grid";
        const branch = input(grid, t("Branch"), "branch", task.branch, 160);
        branch.dir = "ltr";
        const sha = input(grid, t("Latest pushed commit"), "revision", task.revision, 64);
        sha.dir = "ltr";
        sha.pattern = "([a-f0-9]{40}|[a-f0-9]{64})";
        const result = select(
          grid,
          t("Test status"),
          "result",
          Object.entries(statusName).map(([id, title]) => [id, t(title)]),
          task.result
        );
        const who = select(grid, t("Hand off to a colleague (optional)"), "recipient", [
          ["", t("Save without handoff")],
          ...p.people.filter((m) => m.id !== person).map((m) => [m.id, m.name]),
        ]);
        const evidence = input(
          grid,
          t("Test evidence link (optional)"),
          "test_url",
          task.test_url || "",
          500
        );
        evidence.type = "url";
        evidence.required = false;
        evidence.dir = "ltr";
        const next = input(
          form,
          t("Next step (do not include secrets)"),
          "next_step",
          task.next_step,
          500
        );
        const confirm = el("label", "", form);
        const pushed = el("input", "", confirm);
        pushed.type = "checkbox";
        pushed.name = "pushed";
        confirm.append(t("I pushed this exact commit to the project repository."));
        if (!p.repository_url) {
          who.disabled = true;
          el("p", t("Set a repository link for this project before handing off."), form);
        }
        pushed.hidden = true;
        confirm.hidden = true;
        who.addEventListener("change", () => {
          pushed.required = !!who.value;
          pushed.hidden = !who.value;
          confirm.hidden = !who.value;
          if (!who.value) pushed.checked = false;
        });
        el("button", t("Save context"), form);
        who.addEventListener("change", () => {
          form.querySelector("button").textContent = who.value
            ? t("Send handoff")
            : t("Save context");
        });
        button(t("Discard edits"), form, () => {
          form.reset();
          branch.value = task.branch;
          sha.value = task.revision;
          result.value = task.result;
          evidence.value = task.test_url || "";
          next.value = task.next_step;
          who.value = "";
          who.dispatchEvent(new Event("change"));
        });
        track(form);
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const fields = {};
          for (const name of ["branch", "revision", "result", "next_step", "test_url"])
            fields[name] = form.elements[name].value;
          if (who.value) {
            fields.recipient = Number(who.value);
            fields.published = pushed.checked;
          }
          send(
            who.value ? "offer" : "update",
            fields,
            who.value ? t("Handoff sent. Waiting for acceptance.") : t("Context saved."),
            form
          );
        });
      }
    }
    el("h3", t("Recent project activity"), section);
    const events = el("ul", "", section);
    for (const event of p.events) {
      const line = el("li", "", events);
      const date = new Date(event.occurred_at).toLocaleString(language() === "ar" ? "ar-EG" : "en");
      line.textContent = [
        date,
        names.get(event.actor),
        t(actionName[event.action]),
        event.action === "offer" ? names.get(event.recipient) : "",
        event.title,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }
}
signin.addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy) return;
  key = signin.elements.key.value.trim();
  signin.reset();
  request();
});
by("logout").addEventListener("click", () => {
  if (hasDirty() && !window.confirm(t("Discard unsaved changes and sign out?"))) return;
  reset();
  notice.textContent = t("Signed out.");
});

setLanguage("system");
renderLabels();
for (const button of languageButtons) {
  button.addEventListener("click", () => {
    const choice = button.dataset.language;
    if (choice === language() || busy) return;
    if (
      hasDirty() &&
      !window.confirm(t("Other forms have unsaved changes. Discard them and continue?"))
    )
      return;
    setLanguage(choice === "ar" ? "ar" : "en");
    renderLabels();
    notice.textContent = "";
    if (latest) render(latest);
  });
}
