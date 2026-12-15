/** Renders the top dialog from the dialog service with focus trapping,
 * Escape to cancel and restored focus. */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { closeTop, dialogQueue, subscribeDialogs, type DialogRequest } from "../lib/dialogs";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Modal({ request }: { request: DialogRequest }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const target =
      node?.querySelector<HTMLElement>("[data-autofocus]") ??
      node?.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
    return () => previous?.focus?.();
  }, []);
  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && closeTop(undefined)}
    >
      <div
        ref={ref}
        className={request.wide ? "dialog dialog-wide" : "dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`dialog-title-${request.id}`}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            closeTop(undefined);
          }
          if (e.key === "Tab" && ref.current) {
            const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
            if (items.length === 0) {
              e.preventDefault();
              return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !items.includes(active)) {
              // A dialog step can announce itself by focusing a heading or
              // paragraph with tabindex=-1. It is not a tab stop, but keyboard
              // navigation still needs to start here and wrap within the modal.
              const ordered = e.shiftKey ? items.slice().reverse() : items;
              const direction = e.shiftKey
                ? Node.DOCUMENT_POSITION_PRECEDING
                : Node.DOCUMENT_POSITION_FOLLOWING;
              const next =
                active && ref.current.contains(active)
                  ? ordered.find((item) => active.compareDocumentPosition(item) & direction)
                  : undefined;
              e.preventDefault();
              (next ?? ordered[0]).focus();
            } else if (e.shiftKey && active === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && active === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <h2 id={`dialog-title-${request.id}`} className="dialog-title">
          {request.title}
        </h2>
        {request.render(closeTop)}
      </div>
    </div>
  );
}

export function DialogHost() {
  const items = useSyncExternalStore(subscribeDialogs, dialogQueue);
  const top = items[items.length - 1];
  return top ? <Modal key={top.id} request={top} /> : null;
}
