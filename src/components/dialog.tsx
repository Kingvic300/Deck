// In-app modal dialogs. Never window.confirm/prompt: those block the webview.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, cx } from "./ui";

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx(wide ? "w-3xl" : "w-md", "max-h-[90vh] max-w-[94vw] overflow-y-auto rounded-xl border border-line-strong bg-surface p-5 shadow-2xl shadow-black/50")} onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-2 text-title font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirm,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirm: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  // Focus Cancel for destructive actions so Enter never deletes by accident.
  useEffect(() => ref.current?.focus(), []);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="mb-5 text-fg-2">{body}</div>
      <div className="flex justify-end gap-2">
        <button ref={ref} type="button" onClick={onClose} className="h-8 rounded-md border border-line-strong bg-linear-to-b from-fg/9 to-fg/4 px-3 font-medium hover:from-fg/14 hover:to-fg/8">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm();
            onClose();
          }}
          className={cx("h-8 rounded-md px-3 font-medium", danger ? "bg-bad text-white hover:brightness-110" : "bg-accent text-on-accent hover:brightness-110")}
        >
          {confirm}
        </button>
      </div>
    </Modal>
  );
}

export function PromptDialog({
  title,
  label,
  initial = "",
  confirm,
  secret,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial?: string;
  confirm: string;
  /** Password field: hidden text, no autocorrect. */
  secret?: boolean;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // Select the name without its extension, like other file managers.
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <label className="mb-1 block text-meta text-fg-3" htmlFor="prompt-input">
        {label}
      </label>
      <input
        id="prompt-input"
        ref={ref}
        type={secret ? "password" : "text"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && !busy && submit()}
        className="h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none"
        spellCheck={false}
      />
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !value.trim()} onClick={submit}>
          {confirm}
        </Button>
      </div>
    </Modal>
  );
}
