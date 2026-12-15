"use strict";
const by = (id) => document.getElementById(id);
const board = by("board");
const notice = by("notice");
const signin = by("signin");
let key = "";
let session = 0;
let busy = false;
const statusName = { not_run: "لسه ما اتعملش", passed: "ناجح", failed: "فشل", blocked: "متعطل" };
const actionName = {
  create: "فتح مهمة",
  update: "حدّث السياق",
  offer: "عرض تسليم لـ",
  accept: "استلم",
  cancel: "ألغى التسليم",
  finish: "أنهى المهمة",
};
const errors = {
  invalid_credential: "مفتاح الدخول مش صالح.",
  stale_version: "المهمة اتغيّرت من مكان تاني. حدّث اللوحة قبل التعديل.",
  commit_required: "ضيف رقم الـ commit كامل.",
  invalid_recipient: "اختار زميل من نفس المشروع.",
  not_assigned: "المهمة مش متسندة ليك.",
  not_allowed: "معندكش صلاحية للعملية دي.",
  invalid_text: "كمّل البيانات المطلوبة.",
};
function el(tag, value, parent) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (parent) parent.append(node);
  return node;
}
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
  board.replaceChildren();
  signin.reset();
  signin.hidden = false;
  by("logout").hidden = true;
}
async function request(data, success = "") {
  if (busy) return;
  busy = true;
  const epoch = session;
  notice.textContent = "جاري التحميل…";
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
      notice.textContent = errors[out.error] || "العملية ما اكتملتش. حدّث اللوحة وحاول تاني.";
      return;
    }
    signin.hidden = true;
    by("logout").hidden = false;
    render(out);
    notice.textContent = success;
  } catch {
    if (epoch === session) notice.textContent = "تعذّر الاتصال بالسيرفر. حاول تاني.";
  } finally {
    if (epoch === session) busy = false;
  }
}
function render({ person, projects }) {
  board.replaceChildren();
  button("حدّث اللوحة", board, () => request());
  if (!projects.length) el("p", "مفيش مشاريع متاحة لحسابك.", board);
  for (const p of projects) {
    const section = el("section", "", board);
    el("h2", p.name, section);
    const names = new Map(p.people.map((m) => [m.id, m.name]));
    const create = el("form", "", section);
    input(create, "مهمة جديدة", "title", "", 120);
    el("button", "أضف مهمة", create);
    create.addEventListener("submit", (e) => {
      e.preventDefault();
      request(
        { action: "create", project: p.id, title: create.elements.title.value },
        "المهمة اتضافت."
      );
    });
    if (!p.tasks.length) el("p", "مفيش مهام في المشروع ده لسه.", section);
    for (const task of p.tasks) {
      const card = el("article", "", section);
      el("h3", task.title, card);
      el(
        "p",
        (task.state === "done"
          ? "أنهى المهمة: "
          : task.state === "pending"
            ? "مستني الاستلام: "
            : "مسؤول المهمة: ") + names.get(task.assignee),
        card
      );
      if (task.revision) {
        const summary = el("dl", "", card);
        for (const [title, value, ltr] of [
          ["الفرع", task.branch, true],
          ["آخر commit", task.revision, true],
          ["حالة الاختبار (يدوية)", statusName[task.result]],
          ["الخطوة الجاية", task.next_step],
        ]) {
          el("dt", title, summary);
          if (ltr) el("bdi", value, el("dd", "", summary)).dir = "ltr";
          else el("dd", value, summary);
        }
      }
      const send = (action, extra = {}, message = "") =>
        request(
          {
            action,
            project: p.id,
            task: task.id,
            version: task.version,
            ...extra,
          },
          message
        );
      if (task.state === "pending") {
        if (task.assignee === person)
          button("استلم الشغل", card, () => send("accept", {}, "استلمت الشغل."));
        if (p.role === "manager" || task.last_offer_by === person) {
          button("الغِ التسليم", card, () => send("cancel", {}, "التسليم اتلغى."));
        }
      } else if (task.state === "working" && task.assignee === person) {
        button("إنهاء المهمة", card, () => send("finish", {}, "المهمة اتقفلت."));
        const form = el("form", "", card);
        const grid = el("div", "", form);
        grid.className = "grid";
        input(grid, "الفرع", "branch", task.branch, 160).dir = "ltr";
        const sha = input(grid, "آخر commit مرفوع", "revision", task.revision, 64);
        sha.dir = "ltr";
        sha.pattern = "([a-f0-9]{40}|[a-f0-9]{64})";
        select(grid, "حالة الاختبار", "result", Object.entries(statusName), task.result);
        const who = select(grid, "التسليم لزميل (اختياري)", "recipient", [
          ["", "حفظ بدون تسليم"],
          ...p.people.filter((m) => m.id !== person).map((m) => [m.id, m.name]),
        ]);
        input(form, "الخطوة الجاية (بدون بيانات سرية)", "next_step", task.next_step, 500);
        const confirm = el("label", "", form);
        const pushed = el("input", "", confirm);
        pushed.type = "checkbox";
        confirm.append("اتأكدت إن الـ commit مرفوع والزميل يقدر يفتحه");
        pushed.hidden = true;
        confirm.hidden = true;
        who.addEventListener("change", () => {
          pushed.required = !!who.value;
          pushed.hidden = !who.value;
          confirm.hidden = !who.value;
          if (!who.value) pushed.checked = false;
        });
        el("button", "حفظ السياق", form);
        who.addEventListener("change", () => {
          form.querySelector("button").textContent = who.value ? "ابعت تسليم" : "حفظ السياق";
        });
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const fields = {};
          for (const name of ["branch", "revision", "result", "next_step"])
            fields[name] = form.elements[name].value;
          if (who.value) fields.recipient = Number(who.value);
          send(
            who.value ? "offer" : "update",
            fields,
            who.value ? "التسليم اتبعت، مستني الاستلام." : "السياق اتحفظ."
          );
        });
      }
    }
    el("h3", "آخر نشاط المشروع", section);
    const events = el("ul", "", section);
    for (const event of p.events) {
      const line = el("li", "", events);
      const date = new Date(event.occurred_at).toLocaleString("ar-EG");
      line.textContent = [
        date,
        names.get(event.actor),
        actionName[event.action],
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
  reset();
  notice.textContent = "خرجت من اللوحة.";
});
