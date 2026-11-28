// Printers (CUPS): printers and their queues, finding and adding printers, default printer,
// test page, cancelling jobs.
import { useEffect, useState } from "react";
import { Plus, Printer as PrinterIcon, RefreshCw, Search, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { ConfirmDialog, Modal } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { FoundPrinter, Printing } from "../../types/system";

export default function Printers() {
  const { data, error, refresh } = usePoll(api.printing, { interval: 5000 });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  if (!data.installed)
    return (
      <div>
        <PageHeader title="Printers" />
        <Notice>The printing system (CUPS) is not installed. Install it with `sudo apt install cups`.</Notice>
      </div>
    );
  if (!data.running)
    return (
      <div className="space-y-4">
        <PageHeader title="Printers" />
        <Panel>
          <div className="flex flex-wrap items-center gap-3">
            <p className="flex-1 text-fg-2">The printing service (CUPS) is turned off. Turn it on to add and use printers; it starts with the computer from then on.</p>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                run(api.printStart(), "Printing service started.").finally(() => setBusy(false));
              }}
            >
              {busy ? "Starting…" : "Turn on printing"}
            </Button>
          </div>
        </Panel>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      </div>
    );

  const jobsFor = (p: string) => data.jobs.filter((j) => j.printer === p);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Printers"
        subtitle={data.printers.length ? `${data.printers.length} printer${data.printers.length === 1 ? "" : "s"} · ${data.jobs.length} in the queue` : undefined}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus /> Add printer
          </Button>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {data.printers.length === 0 ? (
        <Panel>
          <Empty>No printers yet. Press Add printer: Deck looks for printers on your network and on USB.</Empty>
        </Panel>
      ) : (
        data.printers.map((p) => (
          <Panel
            key={p.name}
            title={
              <span className="flex items-center gap-2">
                <PrinterIcon className={cx("size-4", p.state === "disabled" ? "text-fg-3" : "text-accent")} /> {p.name}
                {p.isDefault && <span className="text-meta font-normal text-accent">default</span>}
              </span>
            }
            meta={p.state === "printing" ? "Printing" : p.state === "disabled" ? "Paused" : "Ready"}
            actions={
              <span className="flex items-center gap-1">
                {!p.isDefault && (
                  <Button className="h-7" variant="ghost" onClick={() => run(api.printAction("default", p.name), `${p.name} is the default printer.`)}>
                    Make default
                  </Button>
                )}
                <Button className="h-7" variant="ghost" onClick={() => run(api.printAction("test", p.name), `Test page sent to ${p.name}.`)}>
                  Test page
                </Button>
                <Button className="h-7" variant="ghost" onClick={() => run(api.printAction(p.state === "disabled" ? "enable" : "disable", p.name), p.state === "disabled" ? `${p.name} resumed.` : `${p.name} paused.`)}>
                  {p.state === "disabled" ? "Resume" : "Pause"}
                </Button>
                <Button className="h-7" variant="ghost" title="Remove printer" onClick={() => setRemove(p.name)}>
                  <Trash2 />
                </Button>
              </span>
            }
          >
            <p className="mb-2 truncate font-mono text-meta text-fg-3" title={p.uri ?? ""}>
              {p.uri}
              {p.detail && ` · ${p.detail}`}
            </p>
            {jobsFor(p.name).length === 0 ? (
              <p className="text-meta text-fg-3">Nothing in the queue.</p>
            ) : (
              <table className="num w-full">
                <tbody>
                  {jobsFor(p.name).map((j) => (
                    <tr key={j.id} className="border-t border-line-soft">
                      <td className="py-1.5 font-mono text-meta">{j.id}</td>
                      <td className="text-fg-2">{j.user}</td>
                      <td className="text-meta text-fg-3">{bytes(j.size * 1024)}</td>
                      <td className="text-meta text-fg-3">{j.submitted}</td>
                      <td className="text-right">
                        <Button className="h-7" variant="ghost" onClick={() => run(api.printAction("cancel", j.id), `Job ${j.id} cancelled.`)}>
                          Cancel
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        ))
      )}
      {adding && <AddPrinter existing={data} onClose={() => setAdding(false)} onAdded={(n) => { setMsg({ tone: "info", text: `${n} added. Send a test page to check it.` }); refresh(); }} />}
      {remove && <ConfirmDialog title={`Remove ${remove}?`} body="Its print queue is cancelled. You can add the printer again later." confirm="Remove" danger onClose={() => setRemove(null)} onConfirm={() => run(api.printAction("remove", remove), `${remove} removed.`)} />}
    </div>
  );
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Printer";

function AddPrinter({ existing, onClose, onAdded }: { existing: Printing; onClose: () => void; onAdded: (name: string) => void }) {
  const [found, setFound] = useState<FoundPrinter[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [uri, setUri] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scan = () => {
    setFound(null);
    setScanError(null);
    api
      .printDiscover()
      .then(setFound)
      .catch((e) => {
        setScanError(errorMessage(e));
        setFound([]);
      });
  };
  // Look once when the dialog opens.
  useEffect(() => {
    scan();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (f: FoundPrinter) => {
    setUri(f.uri);
    setName(safeName(f.name));
  };
  const taken = existing.printers.some((p) => p.name === name);
  const submit = () => {
    setBusy(true);
    setError(null);
    api
      .printAdd(name, uri)
      .then(() => {
        onAdded(name);
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  const field = "h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 focus-visible:border-accent focus-visible:outline-none";
  return (
    <Modal title="Add a printer" onClose={onClose}>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-meta text-fg-3">Found on your network and USB</span>
        <button type="button" onClick={scan} className="flex items-center gap-1 text-meta text-fg-2 hover:text-fg">
          <RefreshCw className="size-3.5" /> Look again
        </button>
      </div>
      <div className="mb-4 max-h-48 overflow-y-auto rounded-md border border-line">
        {found == null ? (
          <p className="flex items-center gap-2 p-3 text-fg-3">
            <Search className="size-4 motion-safe:animate-pulse" /> Looking for printers…
          </p>
        ) : found.length === 0 ? (
          <p className="p-3 text-meta text-fg-3">{scanError ?? "No printers found. Make sure the printer is on and on the same network, or enter its address below."}</p>
        ) : (
          found.map((f) => (
            <button key={f.uri} type="button" onClick={() => pick(f)} className={cx("flex w-full items-center gap-2 border-b border-line-soft px-3 py-2 text-left last:border-0 hover:bg-hover", uri === f.uri && "bg-accent/10")}>
              <PrinterIcon className="size-4 shrink-0 text-fg-3" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{f.name}</span>
                <span className="block truncate font-mono text-meta text-fg-3">{f.uri}</span>
              </span>
              <span className="text-meta text-fg-3">{f.kind === "usb" ? "USB" : "Network"}</span>
            </button>
          ))
        )}
      </div>
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">Address</span>
          <input value={uri} onChange={(e) => setUri(e.target.value)} placeholder="ipp://192.168.1.20/ipp/print" className={cx(field, "font-mono")} spellCheck={false} />
        </label>
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">Name</span>
          <input value={name} onChange={(e) => setName(safeName(e.target.value))} className={field} />
        </label>
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error ?? (taken ? "A printer with this name exists." : null)}
      </p>
      <p className="text-meta text-fg-3">Deck uses driverless printing (IPP Everywhere), which most printers made since about 2012 support.</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !uri.includes("://") || !name || taken} onClick={submit}>
          {busy ? "Adding…" : "Add printer"}
        </Button>
      </div>
    </Modal>
  );
}
