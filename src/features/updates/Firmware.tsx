// Firmware updates through fwupd: BIOS/UEFI, SSDs, docks, Thunderbolt and other devices whose
// makers publish updates on the Linux Vendor Firmware Service.
import { useState } from "react";
import { Cpu, Download, RefreshCw } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { Firmware as FirmwareT } from "../../types/system";

type Device = FirmwareT["devices"][number];

export default function Firmware() {
  const { data, error, loading, refresh } = usePoll(api.firmware, { interval: null });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Device | null>(null);
  const [showAll, setShowAll] = useState(false);

  const check = () => {
    setBusy("refresh");
    setMsg(null);
    api
      .firmwareRefresh()
      .then(refresh)
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(null));
  };
  const install = (d: Device) => {
    setBusy(d.id);
    setMsg({ tone: "info", text: `Updating ${d.name}. Keep the computer plugged in and do not turn it off.` });
    api
      .firmwareUpdate(d.id)
      .then((m) => setMsg({ tone: "info", text: m }))
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => {
        setBusy(null);
        refresh();
      });
  };

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (loading && !data) return <Skeleton label="Asking fwupd about your devices…" showLabel />;
  if (!data) return null;
  if (!data.available)
    return (
      <div>
        <PageHeader title="Firmware" />
        <Notice>Firmware updates use fwupd, which is not installed. Install it with `sudo apt install fwupd`.</Notice>
      </div>
    );

  const withUpdate = data.devices.filter((d) => d.update);
  const list = showAll ? data.devices : data.devices.filter((d) => d.update || d.updatable);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Firmware"
        subtitle={withUpdate.length ? `${withUpdate.length} update${withUpdate.length === 1 ? "" : "s"} available` : "Updates for your computer's BIOS and devices, from the Linux Vendor Firmware Service"}
        actions={
          <Button disabled={busy !== null} onClick={check} title="Downloads the latest update list from fwupd.org">
            <RefreshCw /> {busy === "refresh" ? "Checking…" : "Check for updates"}
          </Button>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {data.note && <Notice>{data.note}</Notice>}
      <Panel
        title="Devices"
        actions={
          <button type="button" className="text-meta text-fg-3 hover:text-fg" onClick={() => setShowAll((s) => !s)}>
            {showAll ? "Only updatable devices" : `Show all ${data.devices.length}`}
          </button>
        }
      >
        {list.length === 0 ? (
          <Empty>No devices here can be updated through fwupd.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {list.map((d) => (
              <li key={d.id} className="py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <Cpu className={cx("size-4 shrink-0", d.update ? "text-accent" : "text-fg-3")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{d.name}</span>
                    <span className="block truncate text-meta text-fg-3">
                      {[d.vendor, d.version && `version ${d.version}`, d.summary].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {d.update ? (
                    <Button variant="primary" className="h-7" disabled={busy !== null} onClick={() => setConfirm(d)}>
                      <Download /> {busy === d.id ? "Updating…" : `Update to ${d.update.version}`}
                    </Button>
                  ) : (
                    <span className="text-meta text-fg-3">{d.updatable ? "Up to date" : "Not updatable"}</span>
                  )}
                </div>
                {d.update?.notes && <p className="mt-2 ml-7 text-meta whitespace-pre-line text-fg-2">{d.update.notes}</p>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {confirm?.update && (
        <ConfirmDialog
          title={`Update ${confirm.name}?`}
          body={
            <>
              Version {confirm.version} to {confirm.update.version}
              {confirm.update.size ? ` (${bytes(confirm.update.size)})` : ""}. Keep the computer plugged in and do not turn it off while it updates.
              {confirm.update.needsReboot && " The update finishes when you restart the computer."}
            </>
          }
          confirm="Update"
          onClose={() => setConfirm(null)}
          onConfirm={() => install(confirm)}
        />
      )}
    </div>
  );
}
