import { useState } from "react";
import { Camera, Mic } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { Button, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { HistoryFile } from "../../types/system";

export default function Privacy() {
  const devices = usePoll(api.privacyDevices, { interval: 3000 });
  const history = usePoll(api.privacyHistory, { interval: null });
  const [confirm, setConfirm] = useState<HistoryFile | "deck" | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Privacy" subtitle="What is recorded about your activity on this machine, and what is using your camera and microphone right now." />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <Panel title="Camera and microphone" meta="checked every 3 s while this page is open">
        {devices.data && devices.data.length === 0 && <Empty>Nothing is using the camera or recording audio.</Empty>}
        <ul className="space-y-1.5">
          {devices.data?.map((d) => (
            <li key={`${d.pid}${d.device}`} className="flex items-center gap-3">
              {d.kind === "camera" ? <Camera className="size-4 text-warn" /> : <Mic className="size-4 text-warn" />}
              <span className="font-medium">{d.process}</span>
              <span className="text-meta text-fg-3">PID {d.pid}</span>
              <span className="font-mono text-meta text-fg-3">{d.device}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-meta text-fg-3">Only your own processes can be seen without root. Audio recorded through PipeWire or PulseAudio shows as the sound server.</p>
      </Panel>

      <Panel title="Activity history">
        {!history.data ? (
          <Skeleton count={3} />
        ) : history.data.length === 0 ? (
          <Empty>No history files found.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {history.data.map((h) => (
              <li key={h.id} className="flex items-center gap-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{h.label}</div>
                  <div className="font-mono text-meta text-fg-3">{h.path}</div>
                </div>
                <span className="num text-meta text-fg-2">
                  {h.entries.toLocaleString()} entries · {bytes(h.size)}
                </span>
                <Button disabled={h.size === 0} onClick={() => setConfirm(h)}>
                  Clear…
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Other data">
        <ul className="space-y-2 text-fg-2">
          <li>
            Thumbnails of your images and browser caches:{" "}
            <button type="button" className="text-accent hover:underline" onClick={() => navigate("cleanup")}>
              Maintenance → Cleanup
            </button>
          </li>
          <li>
            App permissions (Flatpak):{" "}
            <button type="button" className="text-accent hover:underline" onClick={() => navigate("security")}>
              Security Center → App permissions
            </button>
          </li>
          <li className="flex items-center gap-3">
            <span className="flex-1">Deck’s own record of the changes it made (Settings → Permissions).</span>
            <Button onClick={() => setConfirm("deck")}>Clear Deck history…</Button>
          </li>
          <li className="text-meta text-fg-3">Deck sends no telemetry. Network requests happen only for update checks, and for the public IP lookup and speed test when you start them.</li>
        </ul>
      </Panel>

      {confirm && (
        <ConfirmDialog
          title={confirm === "deck" ? "Clear Deck’s operation history?" : `Clear ${confirm.label.toLowerCase()}?`}
          body={confirm === "deck" ? "The list of changes Deck made is deleted. One new entry records that it was cleared." : confirm.id === "recent" ? "Apps no longer show your recently opened files. This cannot be undone." : `The file ${confirm.path} is emptied. Open terminals may write their history again when they close.`}
          confirm="Clear"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const c = confirm;
            (c === "deck" ? api.clearDeckHistory() : api.privacyClear(c.id))
              .then(() => {
                setMsg({ tone: "info", text: "Cleared." });
                history.refresh();
              })
              .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));
          }}
        />
      )}
    </div>
  );
}
