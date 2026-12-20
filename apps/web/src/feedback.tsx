import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertIcon, CheckIcon, XIcon } from "./icons";

export interface ToastItem {
  id: number;
  kind: "ok" | "bad";
  title: string;
  message: string;
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const push = useCallback(
    (kind: ToastItem["kind"], message: string, title?: string) => {
      const id = nextId.current++;
      const item: ToastItem = {
        id,
        kind,
        title: title ?? (kind === "ok" ? "Done" : "Something went wrong"),
        message,
      };
      setToasts((current) => [...current.slice(-3), item]);
      const timer = window.setTimeout(() => dismiss(id), kind === "ok" ? 6000 : 9000);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
    };
  }, []);

  return { toasts, push, dismiss };
}

function splitMessage(message: string) {
  const match = message.match(/^([^.!?]{3,60}[.!?])\s+(.+)$/s);
  if (match) return { title: match[1].replace(/[.]$/, ""), rest: match[2] };
  return null;
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => {
        const split = splitMessage(toast.message);
        const title = split?.title ?? toast.title;
        const body = split?.rest ?? (split ? "" : toast.message);
        return (
          <div
            key={toast.id}
            className={`toast toast-${toast.kind}`}
            role={toast.kind === "bad" ? "alert" : "status"}
            data-toast={toast.kind}
          >
            <span className="toast-icon" aria-hidden="true">
              {toast.kind === "ok" ? <CheckIcon size={22} strokeWidth={2.6} /> : <AlertIcon size={22} />}
            </span>
            <div className="toast-body">
              <strong>{title}</strong>
              {body && <p>{body}</p>}
            </div>
            <button
              type="button"
              className="icon-button toast-close"
              aria-label="Dismiss notification"
              onClick={() => onDismiss(toast.id)}
            >
              <XIcon size={18} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function useDialogFocus(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null || element === document.activeElement);

    const initial = node?.querySelector<HTMLElement>("[data-autofocus]") ?? focusable()[0];
    initial?.focus();

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key === "Tab") {
        const items = focusable();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  return ref;
}

export function Modal({
  open,
  onClose,
  labelledBy,
  className = "",
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useDialogFocus(open, onClose);
  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
}

export function LoadingBar({ active }: { active: boolean }) {
  return (
    <div className={active ? "loading-bar active" : "loading-bar"} aria-hidden="true">
      <span />
    </div>
  );
}

export function Skeleton({ lines = 3, className = "" }: { lines?: number; className?: string }) {
  return (
    <div className={`skeleton ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} style={{ width: `${100 - ((index * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function AnimatedNumber({ value }: { value: number }) {
  const previous = useRef(value);
  const [bump, setBump] = useState(false);
  useEffect(() => {
    if (previous.current !== value) {
      previous.current = value;
      setBump(true);
      const timer = window.setTimeout(() => setBump(false), 650);
      return () => window.clearTimeout(timer);
    }
  }, [value]);
  return <span className={bump ? "count-value bump" : "count-value"}>{value}</span>;
}
