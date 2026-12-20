import { useId, useState } from "react";
import { Modal, Spinner } from "./feedback";
import { CheckCircleIcon, TruckIcon, XIcon } from "./icons";

export function DropCodeDialog({
  shelterName,
  itemText,
  locked,
  onClose,
  onSubmit,
}: {
  shelterName: string;
  itemText: string;
  locked: boolean;
  onClose: () => void;
  onSubmit: (code: string) => Promise<string | null>;
}) {
  const titleId = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(
    locked ? "This drop code is locked. Ask the shelter to issue a new code." : null,
  );
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const [shake, setShake] = useState(false);

  function fail(message: string) {
    setError(message);
    setShake(true);
    window.setTimeout(() => setShake(false), 500);
  }

  async function submit() {
    if (busy) return;
    if (!/^\d{6}$/.test(code)) {
      fail("Enter all 6 digits of the drop code.");
      return;
    }
    setBusy(true);
    setError(null);
    const message = await onSubmit(code);
    setBusy(false);
    if (message) {
      fail(message);
      setCode("");
    }
  }

  return (
    <Modal open onClose={() => !busy && onClose()} labelledBy={titleId} className="drop-modal">
      <button type="button" className="icon-button modal-close" aria-label="Close" onClick={onClose} disabled={busy}>
        <XIcon size={18} />
      </button>
      <div className="drop-modal-art" aria-hidden="true">
        <span className="drop-modal-ring">
          <TruckIcon size={40} />
          <span className="drop-modal-badge">
            <CheckCircleIcon size={18} />
          </span>
        </span>
      </div>
      <h2 id={titleId}>Confirm delivery</h2>
      <p className="drop-modal-lede">
        Enter the 6-digit drop code provided at {shelterName} to confirm delivery of {itemText}.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="drop-code-label" htmlFor="drop-code-input">
          6-digit drop code
        </label>
        <div
          className={`digit-boxes${focused ? " focused" : ""}${error ? " invalid" : ""}${shake ? " shake" : ""}`}
          onClick={() => document.getElementById("drop-code-input")?.focus()}
        >
          {Array.from({ length: 6 }, (_, index) => {
            const digit = code[index];
            const active = focused && index === Math.min(code.length, 5);
            return (
              <span key={index} className={`digit${digit ? " filled" : ""}${active ? " active" : ""}`} aria-hidden="true">
                {digit ?? <i />}
              </span>
            );
          })}
          <input
            id="drop-code-input"
            className="digit-input"
            data-autofocus
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="[0-9]{6}"
            value={code}
            disabled={busy}
            aria-label={`Shelter drop code for ${shelterName}`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "drop-code-error" : undefined}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => {
              setCode(event.target.value.replace(/\D/g, "").slice(0, 6));
              if (error && !locked) setError(null);
            }}
          />
        </div>
        {error && (
          <p id="drop-code-error" className="drop-modal-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="drop-confirm" disabled={busy}>
          {busy ? <Spinner /> : null}
          Confirm delivery
          <CheckCircleIcon size={18} />
        </button>
        <button type="button" className="text-button drop-cancel" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </form>
    </Modal>
  );
}
