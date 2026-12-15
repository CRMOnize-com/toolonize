/** Local command palette: actions, workspaces, members. ARIA combobox. */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ACTION_LABELS, ACTIONS, effectiveKeymap } from "../lib/keymap";
import { paletteItems, runAction, type PaletteItem } from "../lib/commands";
import { setState, useAppState } from "../state/store";
import { t } from "../i18n";

export function CommandPalette() {
  const open = useAppState((s) => s.paletteOpen);
  if (!open) return null;
  return <PaletteBody />;
}

function PaletteBody() {
  const settings = useAppState((s) => s.settings);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const input = inputRef.current;
    input?.focus();
    return () => {
      // Do not steal focus from an action that already moved it elsewhere.
      if (
        document.activeElement === input &&
        previous instanceof HTMLElement &&
        previous !== document.body &&
        previous.isConnected
      ) {
        previous.focus();
      }
    };
  }, []);
  const keymap = useMemo(() => effectiveKeymap(settings?.keymap), [settings]);
  const all: PaletteItem[] = useMemo(
    () => [
      ...ACTIONS.filter((a) => a !== "palette").map((a) => ({
        id: `action:${a}`,
        label: ACTION_LABELS[a],
        hint: keymap[a],
        run: () => runAction(a),
      })),
      ...paletteItems(),
    ],
    [keymap]
  );
  const q = query.trim().toLowerCase();
  const items = all.filter((i) => !q || i.label.toLowerCase().includes(q));
  const close = () => setState({ paletteOpen: false });
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    void item.run();
  };
  const active = Math.min(index, Math.max(0, items.length - 1));
  return (
    <div
      className="dialog-backdrop palette-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Command palette")}>
        <input
          className="input palette-input"
          ref={inputRef}
          role="combobox"
          aria-label={t("Type a command")}
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[active] ? `palette-${active}` : undefined}
          placeholder={t("Type a command")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Tab") {
              // The input is the only tab stop in this modal combobox.
              e.preventDefault();
            } else if (e.key === "Escape") {
              e.preventDefault();
              close();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (items.length === 0) return;
              const step = e.key === "ArrowDown" ? 1 : -1;
              const next = Math.max(0, Math.min(active + step, items.length - 1));
              setIndex(next);
              listRef.current?.children[next]?.scrollIntoView?.({ block: "nearest" });
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(items[active]);
            }
          }}
        />
        <ul
          ref={listRef}
          id="palette-list"
          className="palette-list"
          role="listbox"
          aria-label={t("Command palette")}
        >
          {items.map((item, i) => (
            <li
              key={item.id}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "palette-item palette-item-active" : "palette-item"}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(item);
              }}
            >
              <span>{item.label}</span>
              {item.hint && <kbd>{item.hint}</kbd>}
            </li>
          ))}
        </ul>
        {items.length === 0 && (
          <div className="palette-item muted" role="status">
            {t("No matching command")}
          </div>
        )}
      </div>
    </div>
  );
}
