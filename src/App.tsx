import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { DialogHost } from "./components/DialogHost";
import { GlobalSearch } from "./components/GlobalSearch";
import { TerminalMenu } from "./components/TerminalMenu";
import { runAction } from "./lib/commands";
import { actionFor, effectiveKeymap } from "./lib/keymap";
import { applyTheme } from "./lib/theme";
import { installNoteFlush } from "./lib/notes";
import { installAttention } from "./lib/attention";
import { pruneControllers } from "./terminal/controller";
import {
  attempt,
  dismissNotice,
  getState,
  init,
  refreshSettings,
  setState,
  useAppState,
} from "./state/store";
import { api } from "./lib/ipc";
import { Sidebar } from "./views/Sidebar";
import { WorkspaceScreen } from "./views/WorkspaceScreen";
import "@xterm/xterm/css/xterm.css";
import { setLanguage, t, useLanguage, type Language, type LanguagePref } from "./i18n";
import { scheduleUpdateChecks } from "./lib/updates";

// Secondary screens load on first use; the workspace view stays in the
// main bundle so terminals appear without an extra round trip.
const LaunchersScreen = lazy(() =>
  import("./views/LaunchersScreen").then((m) => ({ default: m.LaunchersScreen }))
);
const SettingsScreen = lazy(() =>
  import("./views/SettingsScreen").then((m) => ({ default: m.SettingsScreen }))
);
const ActivityScreen = lazy(() =>
  import("./views/ActivityScreen").then((m) => ({ default: m.ActivityScreen }))
);

function Toasts() {
  const notices = useAppState((s) => s.notices);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {notices.map((n) => (
        <div
          key={n.id}
          className={`toast toast-${n.level}`}
          role={n.level === "error" ? "alert" : undefined}
        >
          <span>{n.message}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("Dismiss")}
            onClick={() => dismissNotice(n.id)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

function useGlobalShortcuts() {
  const settings = useAppState((s) => s.settings);
  const keymap = useMemo(() => effectiveKeymap(settings?.keymap), [settings]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(".kbd-capture")) return;
      const action = actionFor(event, keymap);
      if (!action) return;
      // In a text field (a note, a dialog) the terminal clipboard and search
      // shortcuts belong to the field; xterm.js's own input is not a field.
      const editing =
        !!target?.matches?.('input, textarea, [contenteditable="true"]') &&
        !target.classList.contains("xterm-helper-textarea");
      if (editing && action.startsWith("terminal.")) return;
      // Capture phase: handled before xterm.js sees the key.
      event.preventDefault();
      event.stopPropagation();
      void runAction(action);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keymap]);
}

function useTheme() {
  const settings = useAppState((s) => s.settings);
  useEffect(() => {
    const update = () => setState({ resolvedTheme: applyTheme(settings) });
    update();
    if (typeof window.matchMedia !== "function") return;
    const queries = [
      "(prefers-color-scheme: light)",
      "(prefers-contrast: more)",
      "(forced-colors: active)",
      "(prefers-reduced-motion: reduce)",
    ].map((q) => window.matchMedia(q));
    queries.forEach((q) => q.addEventListener?.("change", update));
    return () => queries.forEach((q) => q.removeEventListener?.("change", update));
  }, [settings]);
}

function Shell() {
  const [startupLanguage, setStartupLanguage] = useState<LanguagePref>("system");
  const [savingLanguage, setSavingLanguage] = useState(false);
  const settingsLanguage = useAppState((s) => s.settings?.language);
  const lang = useLanguage();
  const ready = useAppState((s) => s.ready);
  const fatal = useAppState((s) => s.fatal);
  const view = useAppState((s) => s.view);
  const sessions = useAppState((s) => s.sessions);
  const presentation = useAppState((s) => s.presentation);
  const pref = fatal ? startupLanguage : (settingsLanguage ?? startupLanguage);
  useLayoutEffect(() => setLanguage(pref), [pref]);
  const chooseLanguage = async (choice: Language) => {
    if (lang === choice || savingLanguage) return;
    const current = getState().settings;
    if (!current || fatal) {
      setStartupLanguage(choice);
      return;
    }
    setSavingLanguage(true);
    try {
      await attempt(async () => {
        await api.updateSettings({ ...current, language: choice });
        await refreshSettings();
      }, t("Could not save settings"));
    } finally {
      setSavingLanguage(false);
    }
  };
  const toolbar = (
    <div className="app-utility-bar">
      <div className="language-switch" role="group" aria-label={t("Language")} dir="ltr">
        <button
          type="button"
          lang="en"
          aria-label="EN"
          aria-pressed={lang === "en"}
          disabled={savingLanguage}
          onClick={() => void chooseLanguage("en")}
        >
          EN
        </button>
        <button
          type="button"
          lang="ar"
          aria-label="AR"
          aria-pressed={lang === "ar"}
          disabled={savingLanguage}
          onClick={() => void chooseLanguage("ar")}
        >
          AR
        </button>
      </div>
    </div>
  );
  useTheme();
  useGlobalShortcuts();
  useEffect(() => {
    installNoteFlush();
    installAttention();
    void init();
    return scheduleUpdateChecks();
  }, []);
  useEffect(() => {
    if (ready) pruneControllers(new Set(Object.keys(sessions)));
  }, [ready, sessions]);

  const content = !ready ? (
    <div className="splash" role="status" aria-live="polite">
      <span className="brand-mark" aria-hidden="true">
        ▣
      </span>{" "}
      {t("Starting ToolOnize…")}
    </div>
  ) : fatal ? (
    <div className="splash">
      <div className="alert alert-danger" role="alert">
        <strong>{t("ToolOnize could not reach its core.")}</strong>
        <p>{fatal}</p>
        <p className="muted small">
          {t("Reload the window to retry. Running terminals are not affected by a reload.")}
        </p>
      </div>
    </div>
  ) : (
    <div className={presentation ? "app presenting" : "app"}>
      {!presentation && <Sidebar />}
      {presentation && (
        <button
          type="button"
          className="btn btn-sm presentation-exit"
          onClick={() => setState({ presentation: false })}
        >
          {t("Exit presentation (Ctrl+Shift+F11)")}
        </button>
      )}
      <main className="main" id="main">
        {view === "workspace" && <WorkspaceScreen />}
        <Suspense fallback={<div className="muted small screen-loading">{t("Loading…")}</div>}>
          {view === "launchers" && <LaunchersScreen />}
          {view === "settings" && <SettingsScreen />}
          {view === "activity" && <ActivityScreen />}
        </Suspense>
      </main>
      <Toasts />
      <CommandPalette />
      <GlobalSearch />
      <TerminalMenu />
      <DialogHost />
    </div>
  );
  return (
    <div className="app-frame">
      {toolbar}
      {content}
    </div>
  );
}

export default function App() {
  return <Shell />;
}
