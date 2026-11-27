import { useState } from "react";
import { MousePointer2, PanelTop, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { Button, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { DeskSettings } from "./shared";

export default function DesktopSettings() {
  const sc = usePoll(api.shortcuts, { interval: null });
  const [keys, setKeys] = useState("");
  const [cmd, setCmd] = useState("");
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const editable = sc.data?.some((s) => s.editable) ?? false;
  const launch = (w: "panel" | "mouse") => api.launchSettings(w).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Desktop Settings"
        subtitle="Windows, keyboard, touchpad, screen lock and shortcuts. Screen timeouts are in Power Manager; login programs in Startup Manager."
        actions={
          <>
            <Button onClick={() => launch("panel")}>
              <PanelTop /> Panel preferences
            </Button>
            <Button onClick={() => launch("mouse")}>
              <MousePointer2 /> Mouse and touchpad
            </Button>
          </>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DeskSettings groups={["Windows", "Keyboard and mouse", "Screen lock"]} />
      <Panel title="Keyboard shortcuts" meta={editable ? "custom commands" : "read only on this desktop"}>
        {!sc.data ? (
          <Skeleton count={6} />
        ) : sc.data.length === 0 ? (
          <Empty>No custom shortcuts.</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {sc.data.map((s) => (
                <tr key={s.keys} className="border-t border-line-soft first:border-0">
                  <td className="w-56 py-1.5">
                    <kbd className="rounded border border-line-strong bg-raised px-1.5 py-px font-mono text-meta">{s.keys}</kbd>
                  </td>
                  <td className="selectable truncate font-mono text-meta text-fg-2">{s.command}</td>
                  <td className="w-10 text-right">
                    {s.editable && (
                      <button type="button" aria-label={`Remove ${s.keys}`} onClick={() => api.setShortcut(s.keys, null).then(sc.refresh).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {editable && (
          <form
            className="mt-4 flex flex-wrap gap-2 border-t border-line-soft pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              api
                .setShortcut(keys.trim(), cmd.trim())
                .then(() => {
                  setKeys("");
                  setCmd("");
                  sc.refresh();
                })
                .catch((x) => setMsg({ tone: "warn", text: errorMessage(x) }));
            }}
          >
            <input value={keys} onChange={(e) => setKeys(e.target.value)} placeholder="<Primary><Alt>d" aria-label="Keys" className="h-8 w-48 rounded-md border border-line-strong bg-raised px-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
            <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Command, e.g. deck" aria-label="Command" className="h-8 min-w-64 flex-1 rounded-md border border-line-strong bg-raised px-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
            <Button variant="primary" disabled={!keys.trim() || !cmd.trim()}>
              <Plus /> Add shortcut
            </Button>
          </form>
        )}
      </Panel>
      <p className="text-meta text-fg-3">
        Deck’s own shortcuts (Ctrl+Space, Ctrl+B and others) are listed in the{" "}
        <button type="button" className="text-accent hover:underline" onClick={() => navigate("command-center")}>
          Command Center
        </button>
        .
      </p>
    </div>
  );
}
