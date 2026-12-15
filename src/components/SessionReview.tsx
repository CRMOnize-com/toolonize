import { useRef, useState } from "react";
import { t } from "../i18n";
import { memberTitle, startMember } from "../lib/actions";
import { openDialog } from "../lib/dialogs";
import type { ResumeTerminal } from "../lib/ipc";
import { getState, notify, sessionFor, useAppState, type AppState } from "../state/store";

function outcomeLabel(kind: ResumeTerminal["outcome"]["kind"]): string {
  switch (kind) {
    case "restored":
      return t("Started again");
    case "left_stopped":
      return t("Left stopped");
    case "restore_disabled":
      return t("Automatic restore is off");
    case "failed":
      return t("Could not restore");
  }
}

function available(workspaces: AppState["workspaces"], row: ResumeTerminal) {
  const w = workspaces.find((item) => item.id === row.workspace_id && !item.staged_import);
  const m = w?.members.find(
    (item) => item.id === row.member_id && item.member_type !== "external_app"
  );
  return w && m ? { w, m } : null;
}

export function SessionReview() {
  const report = useAppState((s) => s.startup?.resume);
  const workspaces = useAppState((s) => s.workspaces);
  const sessions = useAppState((s) => s.sessions);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const start = async (row: ResumeTerminal) => {
    if (pending.current) return;
    const target = available(getState().workspaces, row);
    if (!target || sessionFor(getState(), row.workspace_id, row.member_id)) return;
    pending.current = true;
    setBusy(true);
    try {
      const confirmed = await openDialog<boolean>(t("Start this terminal?"), (close) => (
        <>
          <div className="dialog-body">
            <p>
              <strong>
                <bdi>{memberTitle(target.m)}</bdi>
              </strong>
              {" · "}
              <bdi>{target.w.name}</bdi>
            </p>
            <p>{t("This starts only the selected terminal with its current settings.")}</p>
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn" data-autofocus onClick={() => close(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => close(true)}>
              {t("Start terminal")}
            </button>
          </div>
        </>
      ));
      if (!confirmed) return;
      const current = available(getState().workspaces, row);
      if (
        current &&
        current.m.launcher_id === target.m.launcher_id &&
        current.m.authorized_fingerprint === target.m.authorized_fingerprint &&
        memberTitle(current.m) === memberTitle(target.m)
      ) {
        await startMember(current.w, current.m, { focus: false });
      } else {
        notify("warning", t("This terminal changed. Review it before starting again."));
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  if (!report) return null;
  const records = report.terminals ?? [];
  const outsideLimit = report.outside_review_limit ?? 0;
  if (!(
    records.length ||
    outsideLimit ||
    report.restored ||
    report.left_stopped.length ||
    report.failed.length ||
    report.crashed
  ))
    return null;

  return (
    <section className="screen-section" aria-labelledby="last-session-heading">
      <h2 className="subhead" id="last-session-heading">
        {t("Last session")}
      </h2>
      <p className="muted small">
        {t(
          "What happened at the last startup. Starting a terminal here does not open the workspace or start any other terminals."
        )}
      </p>
      {report.crashed && <p className="muted small">{t("The previous run ended unexpectedly.")}</p>}
      <p>{t("Terminals started again: {n}", { n: report.restored })}</p>
      {records.length > 0 ? (
        <ul className="session-review-list">
          {records.map((row) => {
            const key = JSON.stringify([row.workspace_id, row.member_id]);
            const target = available(workspaces, row);
            const existing = Object.values(sessions).find(
              (s) => s.workspace_id === row.workspace_id && s.member_id === row.member_id
            );
            const canStart =
              row.outcome.kind === "left_stopped" || row.outcome.kind === "restore_disabled";
            const status =
              canStart && existing ? t("Session now exists") : outcomeLabel(row.outcome.kind);
            return (
              <li key={key} className="session-review-row">
                <div className="grow">
                  <strong>
                    <bdi>{row.title}</bdi>
                  </strong>
                  {target && (
                    <p className="muted small">
                      <bdi>{target.w.name}</bdi>
                    </p>
                  )}
                  <p className="small">{status}</p>
                  {row.outcome.kind === "failed" && (
                    <p className="muted small">
                      <bdi>{row.outcome.reason}</bdi>
                    </p>
                  )}
                </div>
                {canStart && !existing && target && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={t("Review start for {name} in {workspace}", {
                      name: memberTitle(target.m),
                      workspace: target.w.name,
                    })}
                    aria-disabled={busy}
                    onClick={() => void start(row)}
                  >
                    {t("Review and start")}
                  </button>
                )}
                {canStart && !existing && !target && (
                  <span className="muted small">{t("Unavailable terminal")}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          {report.left_stopped.map((name, i) => (
            <p key={i}>
              <bdi>{name}</bdi> · {t("Left stopped")}
            </p>
          ))}
          {report.failed.map((details, i) => (
            <p key={i}>
              <bdi>{details}</bdi> · {t("Could not restore")}
            </p>
          ))}
        </>
      )}
      {outsideLimit > 0 && (
        <p className="muted small">
          {t("Previous terminals outside the startup review limit: {n}", { n: outsideLimit })}
        </p>
      )}
    </section>
  );
}
