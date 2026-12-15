import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import markup from "./index.html?raw";

const task = {
  id: 1,
  title: "Demo handoff",
  version: 1,
  assignee: 1,
  state: "working",
  branch: "main",
  revision: "a".repeat(40),
  next_step: "Open pull request",
  result: "not_run",
  access_state: "unconfirmed",
  test_url: "https://ci.example.com/runs/1",
};
const data = {
  person: 1,
  projects: [
    {
      id: 1,
      name: "Demo project",
      role: "manager",
      repository_url: "https://github.com/example/project.git",
      people: [
        { id: 1, name: "Dev A" },
        { id: 2, name: "Dev B" },
      ],
      tasks: [task],
      events: [],
    },
  ],
};
const reply = (value = data) => ({ ok: true, status: 200, json: async () => value });

describe("Teams pilot board", () => {
  let fetch;
  let confirm;
  beforeEach(async () => {
    vi.resetModules();
    fetch = vi.fn().mockResolvedValue(reply());
    confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("confirm", confirm);
    document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
    await import("./board.js");
    expect(screen.getByRole("button", { name: "EN" })).toBeVisible();
    expect(screen.getByRole("button", { name: "AR" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    fireEvent.change(screen.getByLabelText("Team access key"), {
      target: { value: "a".repeat(43) },
    });
    fireEvent.submit(document.querySelector("#signin"));
    await screen.findByRole("heading", { name: "Demo handoff" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders English and Arabic from the shared catalog with the right direction", () => {
    expect(document.documentElement.dir).toBe("ltr");
    expect(screen.getByRole("button", { name: "EN" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Finish task" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    expect(document.documentElement.lang).toBe("ar");
    expect(screen.getByRole("button", { name: "AR" })).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.getByRole("button", { name: "إنهاء المهمة" })).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps unsaved context when the user declines discarding it during an unrelated change", () => {
    fireEvent.change(screen.getByLabelText("Branch"), { target: { value: "feature/unsaved" } });
    const newTitle = screen.getByLabelText("New task");
    fireEvent.change(newTitle, { target: { value: "Unrelated task" } });
    fireEvent.submit(newTitle.form);
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Branch")).toHaveValue("feature/unsaved");
    expect(newTitle).toHaveValue("Unrelated task");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("allows a refresh after explicit discard", async () => {
    fireEvent.change(screen.getByLabelText("Branch"), { target: { value: "feature/unsaved" } });
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh board" }));
    await waitFor(() => expect(screen.getByLabelText("Branch")).toHaveValue("main"));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("requires save or discard before finishing, then can finish", async () => {
    const card = within(screen.getByRole("article"));
    fireEvent.change(card.getByLabelText("Branch"), { target: { value: "feature/unsaved" } });
    fireEvent.click(card.getByRole("button", { name: "Finish task" }));
    expect(screen.getByRole("status")).toHaveTextContent("Save or discard");
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(card.getByRole("button", { name: "Discard edits" }));
    expect(card.getByLabelText("Branch")).toHaveValue("main");
    const updated = structuredClone(data);
    updated.projects[0].tasks[0].state = "done";
    fetch.mockResolvedValueOnce(reply(updated));
    fireEvent.click(card.getByRole("button", { name: "Finish task" }));
    await screen.findByText("Finished by: Dev A");
    expect(JSON.parse(fetch.mock.lastCall[1].body).action).toBe("finish");
  });

  it("can offer a handoff in the translated board", async () => {
    const target = screen.getByLabelText("Hand off to a colleague (optional)");
    fireEvent.change(target, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /I pushed/ }));
    const updated = structuredClone(data);
    Object.assign(updated.projects[0].tasks[0], {
      state: "pending",
      assignee: 2,
      last_offer_by: 1,
    });
    fetch.mockResolvedValueOnce(reply(updated));
    fireEvent.submit(target.form);
    await screen.findByText("Waiting for acceptance: Dev B");
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toMatchObject({
      action: "offer",
      recipient: 2,
      published: true,
      test_url: "https://ci.example.com/runs/1",
    });
  });
  it("requires recipient confirmation and displays only explicitly supplied links", async () => {
    const pending = structuredClone(data);
    pending.person = 2;
    Object.assign(pending.projects[0].tasks[0], { state: "pending", assignee: 2, version: 2 });
    fetch.mockResolvedValueOnce(reply(pending));
    fireEvent.click(screen.getByRole("button", { name: "Refresh board" }));
    await screen.findByText("Waiting for acceptance: Dev B");
    expect(screen.getByRole("link", { name: "Open repository" })).toHaveAttribute(
      "href",
      "https://github.com/example/project.git"
    );
    expect(screen.getByRole("link", { name: "Open test evidence" })).toHaveAttribute(
      "href",
      "https://ci.example.com/runs/1"
    );
    expect(screen.getByRole("link", { name: "Open exact commit on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/example/project/commit/" + "a".repeat(40)
    );
    expect(screen.getByText("Recipient has not confirmed access")).toBeVisible();
    const check = screen.getByRole("checkbox", { name: /I opened this exact commit/ });
    fireEvent.submit(check.form);
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(check);
    const accepted = structuredClone(pending);
    Object.assign(accepted.projects[0].tasks[0], { state: "working", access_state: "confirmed" });
    fetch.mockResolvedValueOnce(reply(accepted));
    fireEvent.submit(check.form);
    await screen.findByText("Recipient confirmed access to this commit");
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toMatchObject({
      action: "accept",
      access_confirmed: true,
    });
  });
});
