// Rename many files at once: find and replace, add text, number them, or change case, with a
// preview of every new name before anything changes.
import { useMemo, useState } from "react";
import { api, errorMessage } from "../../services/api";
import { Button, cx } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { Select } from "../../components/Select";

type Mode = "replace" | "add" | "number" | "case";

const splitExt = (n: string) => {
  const i = n.lastIndexOf(".");
  return i > 0 ? [n.slice(0, i), n.slice(i)] : [n, ""];
};

export function BatchRename({ paths, onClose, onDone }: { paths: string[]; onClose: () => void; onDone: (n: number) => void }) {
  const [mode, setMode] = useState<Mode>("replace");
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [base, setBase] = useState("File");
  const [start, setStart] = useState(1);
  const [caseMode, setCaseMode] = useState<"lower" | "upper" | "title">("lower");
  const [keepExt, setKeepExt] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const names = useMemo(() => paths.map((p) => p.split("/").pop() ?? p), [paths]);
  // Typed by hand, so it can be half finished.
  const pattern = useMemo(() => {
    if (!find) return null;
    try {
      return new RegExp(regex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "gu" : "giu");
    } catch {
      return "bad" as const;
    }
  }, [find, regex, caseSensitive]);
  const digits = String(start + paths.length - 1).length;
  const preview = useMemo(
    () =>
      names.map((n, i) => {
        const [stem, ext] = keepExt ? splitExt(n) : [n, ""];
        let out = stem;
        if (mode === "replace" && pattern && pattern !== "bad") {
          // Without patterns a "$" in the new text is only a "$".
          out = regex ? stem.replace(pattern, replace) : stem.replace(pattern, () => replace);
        } else if (mode === "add") out = `${prefix}${stem}${suffix}`;
        else if (mode === "number") out = `${base}${base ? " " : ""}${String(start + i).padStart(Math.max(2, digits), "0")}`;
        else if (mode === "case") out = caseMode === "lower" ? stem.toLowerCase() : caseMode === "upper" ? stem.toUpperCase() : stem.toLowerCase().replace(/(^|[\s_-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
        return out + ext;
      }),
    [names, mode, pattern, regex, replace, prefix, suffix, base, start, caseMode, keepExt, digits],
  );
  const changed = preview.filter((p, i) => p !== names[i]).length;
  const dupes = new Set(preview.filter((p, i) => preview.indexOf(p) !== i));
  const bad = preview.some((p) => !p.trim() || p.includes("/"));

  const submit = () => {
    setBusy(true);
    setError(null);
    api
      .batchRename(paths.map((p, i) => [p, preview[i]] as [string, string]).filter(([, n], i) => n !== names[i]))
      .then((n) => {
        onDone(n);
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  const field = "h-8 w-full rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none";
  return (
    <Modal title={`Rename ${paths.length} items`} onClose={onClose}>
      <div className="space-y-3">
        <Select label="How" value={mode} onChange={setMode} options={[{ value: "replace", label: "Find and replace" }, { value: "add", label: "Add text before or after" }, { value: "number", label: "Name and number" }, { value: "case", label: "Change case" }]} className="w-full" />
        {mode === "replace" && (
          <div className="grid grid-cols-2 gap-2">
            <input autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" className={field} spellCheck={false} />
            <input value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="Replace with" className={field} spellCheck={false} />
            <label className="col-span-2 flex items-center gap-2 text-meta text-fg-2">
              <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Match case
            </label>
            <label className="col-span-2 flex items-center gap-2 text-meta text-fg-2">
              <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regular expression; $1 is the first group
            </label>
          </div>
        )}
        {mode === "add" && (
          <div className="grid grid-cols-2 gap-2">
            <input autoFocus value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="Before the name" className={field} spellCheck={false} />
            <input value={suffix} onChange={(e) => setSuffix(e.target.value)} placeholder="After the name" className={field} spellCheck={false} />
          </div>
        )}
        {mode === "number" && (
          <div className="grid grid-cols-[2fr_1fr] gap-2">
            <input autoFocus value={base} onChange={(e) => setBase(e.target.value)} placeholder="Holiday" className={field} spellCheck={false} />
            <input type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))} className={field} title="First number" />
          </div>
        )}
        {mode === "case" && <Select label="Case" value={caseMode} onChange={setCaseMode} options={[{ value: "lower", label: "lowercase" }, { value: "upper", label: "UPPERCASE" }, { value: "title", label: "Title Case" }]} className="w-full" />}
        <label className="flex items-center gap-2 text-meta text-fg-2">
          <input type="checkbox" checked={keepExt} onChange={(e) => setKeepExt(e.target.checked)} /> Leave file extensions as they are
        </label>
        <div className="max-h-56 overflow-y-auto rounded-md border border-line">
          <table className="w-full text-meta">
            <tbody>
              {names.map((n, i) => (
                <tr key={paths[i]} className="border-b border-line-soft last:border-0">
                  <td className="max-w-0 truncate px-2 py-1 font-mono text-fg-3" title={n}>
                    {n}
                  </td>
                  <td className={cx("max-w-0 truncate px-2 py-1 font-mono", dupes.has(preview[i]) ? "text-bad" : preview[i] !== n ? "text-fg" : "text-fg-3")} title={preview[i]}>
                    {preview[i]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error ?? (mode === "replace" && pattern === "bad" ? "This regular expression is not complete." : dupes.size ? "Some files would get the same name." : bad ? "Every file needs a name without /." : null)}
      </p>
      <div className="mt-3 flex items-center justify-end gap-2">
        <span className="mr-auto text-meta text-fg-3">{changed} of {paths.length} change</span>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !changed || dupes.size > 0 || bad} onClick={submit}>
          {busy ? "Renaming…" : `Rename ${changed}`}
        </Button>
      </div>
    </Modal>
  );
}
