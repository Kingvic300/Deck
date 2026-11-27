import { useState } from "react";
import { BatteryMedium, RefreshCw, Search } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Toggle, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import type { BtDevice } from "../../types/system";

export default function BluetoothPage() {
  const { data, error, refresh } = usePoll(api.bluetooth, { interval: 10000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [forget, setForget] = useState<BtDevice | null>(null);

  const act = (key: string, p: Promise<unknown>, ok: string) => {
    setBusy(key);
    p.then(() => setMsg({ tone: "info", text: ok }))
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => {
        setBusy(null);
        refresh();
      });
  };

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  if (!data.available)
    return (
      <div className="max-w-3xl">
        <PageHeader title="Bluetooth" />
        <Notice>No Bluetooth adapter is available, or BlueZ is not installed (`sudo apt install bluez`). If the adapter is blocked, check `rfkill list`.</Notice>
      </div>
    );

  const paired = data.devices.filter((d) => d.paired);
  const nearby = data.devices.filter((d) => !d.paired);

  const Row = ({ d }: { d: BtDevice }) => (
    <li className="flex items-center gap-3 py-2.5">
      <span className={cx("size-2 shrink-0 rounded-full", d.connected ? "bg-ok" : "bg-line-strong")} title={d.connected ? "Connected" : "Not connected"} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{d.name}</div>
        <div className="font-mono text-meta text-fg-3">
          {d.mac}
          {d.icon && ` · ${d.icon.replace(/-/g, " ")}`}
        </div>
      </div>
      {d.battery != null && (
        <span className="flex items-center gap-1 text-meta text-fg-2">
          <BatteryMedium className="size-4" /> {d.battery}%
        </span>
      )}
      {d.paired ? (
        <>
          <Button disabled={busy !== null} onClick={() => act(d.mac, api.btAction(d.connected ? "disconnect" : "connect", d.mac), `${d.name} ${d.connected ? "disconnected" : "connected"}.`)}>
            {busy === d.mac ? "Working…" : d.connected ? "Disconnect" : "Connect"}
          </Button>
          <Button variant="ghost" onClick={() => setForget(d)}>
            Forget
          </Button>
        </>
      ) : (
        <Button disabled={busy !== null} onClick={() => act(d.mac, api.btAction("pair", d.mac), `Paired with ${d.name}.`)}>
          {busy === d.mac ? "Pairing…" : "Pair"}
        </Button>
      )}
    </li>
  );

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader
        title="Bluetooth"
        subtitle={data.controller ? `Adapter “${data.controller}”${data.discoverable ? ", visible to other devices" : ""}` : undefined}
        actions={
          <>
            <label className="flex items-center gap-2">
              <Toggle label="Bluetooth" checked={data.powered} onChange={(on) => act("power", api.btAction(on ? "power-on" : "power-off"), `Bluetooth turned ${on ? "on" : "off"}.`)} /> On
            </label>
            <Button variant="ghost" onClick={refresh}>
              <RefreshCw />
            </Button>
          </>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="Paired devices">{paired.length ? <ul className="divide-y divide-line-soft">{paired.map((d) => <Row key={d.mac} d={d} />)}</ul> : <Empty>No paired devices.</Empty>}</Panel>
      <Panel
        title="Nearby"
        actions={
          <Button className="h-7" disabled={!data.powered || busy !== null} onClick={() => act("scan", api.btAction("scan"), "Scan finished.")}>
            <Search /> {busy === "scan" ? "Scanning 8 s…" : "Scan"}
          </Button>
        }
      >
        {nearby.length ? <ul className="divide-y divide-line-soft">{nearby.map((d) => <Row key={d.mac} d={d} />)}</ul> : <Empty>{data.powered ? "Press Scan to look for devices in pairing mode." : "Turn Bluetooth on to find devices."}</Empty>}
      </Panel>
      {forget && <ConfirmDialog title={`Forget ${forget.name}?`} body="The device is unpaired. You will need to pair it again to use it." confirm="Forget" onClose={() => setForget(null)} onConfirm={() => act(forget.mac, api.btAction("remove", forget.mac), `${forget.name} forgotten.`)} />}
    </div>
  );
}
