import { useLayoutEffect, useRef, useState } from "react";
import { memberTitle } from "../lib/actions";
import { openDialog } from "../lib/dialogs";
import {
  api,
  errorMessage,
  type LaunchGroup,
  type LaunchGroupOutcome,
  type WorkspaceView,
} from "../lib/ipc";
import { refreshWorkspaces, setState, useAppState } from "../state/store";
import { t } from "../i18n";

type Mode =
  | { kind: "list" }
  | { kind: "edit"; group: LaunchGroup | null }
  | { kind: "run" | "delete"; group: LaunchGroup };

export function LaunchGroupsButton({ workspace }: { workspace: WorkspaceView }) {
  if (workspace.staged_import || !workspace.members.some((m) => m.member_type !== "external_app"))
    return null;
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() =>
        void openDialog(
          t("Launch groups"),
          (close) => <Groups workspaceId={workspace.id} close={() => close(undefined)} />,
          { wide: true }
        )
      }
    >
      {t("Launch groups")}
    </button>
  );
}

function Groups({ workspaceId, close }: { workspaceId: string; close: () => void }) {
  const w = useAppState((s) => s.workspaces.find((entry) => entry.id === workspaceId));
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [name, setName] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [outcomes, setOutcomes] = useState<LaunchGroupOutcome[] | null>(null);
  const previousMode = useRef<Mode["kind"]>("list");
  const groupNameField = useRef<HTMLInputElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const stepText = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (previousMode.current === mode.kind) return;
    previousMode.current = mode.kind;
    (groupNameField.current ?? stepHeading.current ?? stepText.current)?.focus();
  }, [mode.kind]);

  const members = w?.members.filter((m) => m.member_type !== "external_app") ?? [];
  const groups = w?.launch_groups ?? [];
  const label = (id: string) => {
    const m = members.find((member) => member.id === id);
    return m ? memberTitle(m) : t("Unavailable terminal");
  };

  const transition = (next: Mode) => {
    setIssue("");
    if (next.kind !== "list") setOutcomes(null);
    if (next.kind === "edit") {
      setName(next.group?.name ?? "");
      setSelection(next.group?.member_ids ?? []);
    }
    setMode(next);
  };
  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setIssue("");
    try {
      await action();
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!w)
    return (
      <p className="dialog-body" role="alert">
        {t("Workspace is no longer available")}
      </p>
    );

  return (
    <>
      <div className="dialog-body launch-groups-body" aria-busy={busy}>
        {mode.kind === "list" && (
          <>
            <p className="muted" ref={stepText} tabIndex={-1}>
              {t(
                "Save a selection of terminals to start together. Nothing starts until you confirm."
              )}
            </p>
            {groups.length === 0 && <p>{t("No launch groups yet.")}</p>}
            <ul className="plain-list launch-group-list">
              {groups.map((group) => (
                <li className="launch-group-row" key={group.id}>
                  <div className="grow">
                    <strong dir="auto">{group.name}</strong>
                    <div className="muted small">
                      {t("Terminals: {n}", { n: group.member_ids.length })}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy}
                    onClick={() => transition({ kind: "run", group })}
                  >
                    {t("Review group")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => transition({ kind: "edit", group })}
                  >
                    {t("Edit group")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => transition({ kind: "delete", group })}
                  >
                    {t("Remove group")}
                  </button>
                </li>
              ))}
            </ul>
            {outcomes && (
              <ul role="status" className="plain-list launch-group-results">
                {outcomes.map((o) => (
                  <li key={o.member_id}>
                    <strong>{label(o.member_id)}</strong>
                    {" · "}
                    {o.outcome === "started"
                      ? t("Started")
                      : o.outcome === "existing"
                        ? t("Existing session left unchanged")
                        : t("Could not start")}
                    {o.reason && (
                      <span className="muted">
                        {" · "}
                        {o.reason}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {mode.kind === "edit" && (
          <>
            <label className="field">
              <span className="field-label">{t("Group name")}</span>
              <input
                className="input"
                ref={groupNameField}
                dir="auto"
                value={name}
                maxLength={80}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <fieldset className="card">
              <legend>{t("Choose terminals")}</legend>
              {members.map((m) => (
                <label key={m.id} className="check">
                  <input
                    type="checkbox"
                    checked={selection.includes(m.id)}
                    disabled={busy}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setSelection((ids) =>
                        checked ? [...ids, m.id] : ids.filter((id) => id !== m.id)
                      );
                    }}
                  />
                  {memberTitle(m)}
                </label>
              ))}
            </fieldset>
          </>
        )}
        {mode.kind === "run" && (
          <>
            <h2 ref={stepHeading} tabIndex={-1}>
              {t("Start group: {name}", { name: mode.group.name })}
            </h2>
            <p>{t("Only these terminals will be started. Existing sessions stay as they are.")}</p>
            <ul>
              {mode.group.member_ids.map((id) => (
                <li key={id}>{label(id)}</li>
              ))}
            </ul>
          </>
        )}
        {mode.kind === "delete" && (
          <p ref={stepText} tabIndex={-1}>
            {t("Remove {name}? Its terminals and sessions will not be changed.", {
              name: mode.group.name,
            })}
          </p>
        )}
        {issue && (
          <p className="field-error" role="alert">
            {issue}
          </p>
        )}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={mode.kind === "list" ? close : () => transition({ kind: "list" })}
        >
          {mode.kind === "list" ? t("Close") : t("Back")}
        </button>
        {mode.kind === "list" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || groups.length >= 12}
            onClick={() => transition({ kind: "edit", group: null })}
          >
            {t("New group")}
          </button>
        )}
        {mode.kind === "edit" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !name.trim() || !selection.length}
            onClick={() =>
              void perform(async () => {
                await api.saveLaunchGroup(
                  workspaceId,
                  mode.group?.id ?? null,
                  name.trim(),
                  selection
                );
                await refreshWorkspaces();
                transition({ kind: "list" });
              })
            }
          >
            {t("Save group")}
          </button>
        )}
        {mode.kind === "run" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const result = await api.runLaunchGroup(
                  workspaceId,
                  mode.group.id,
                  mode.group.member_ids
                );
                setOutcomes(result);
                if (result.some((o) => o.outcome !== "denied")) {
                  setState((s) => ({
                    pendingChoice: { ...s.pendingChoice, [workspaceId]: false },
                  }));
                }
                transition({ kind: "list" });
              })
            }
          >
            {t("Start group")}
          </button>
        )}
        {mode.kind === "delete" && (
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await api.deleteLaunchGroup(workspaceId, mode.group.id);
                await refreshWorkspaces();
                transition({ kind: "list" });
              })
            }
          >
            {t("Remove group")}
          </button>
        )}
      </div>
    </>
  );
}
