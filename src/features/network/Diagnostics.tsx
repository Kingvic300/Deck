import { useState } from "react";
import { CheckCircle2, CircleX, Gauge, Play } from "lucide-react";
import { api, errorMessage, exportText } from "../../services/api";
import { Button, Empty, Notice, PageHeader, Panel, Readout } from "../../components/ui";
import { Select } from "../../components/Select";
import { rate } from "../../utils/format";
import type { Check, Speed } from "../../types/system";

type Tool = "ping" | "traceroute" | "dns";

export default function Diagnostics() {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [tool, setTool] = useState<Tool>("ping");
  const [host, setHost] = useState("debian.org");
  const [record, setRecord] = useState("A");
  const [out, setOut] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState<Speed | string | null>(null);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const runCheck = () => {
    setChecking(true);
    api
      .connectivity()
      .then(setChecks)
      .catch((e) => setMsg(errorMessage(e)))
      .finally(() => setChecking(false));
  };
  const runTool = () => {
    setRunning(true);
    setOut(null);
    const p = tool === "ping" ? api.ping(host, 5) : tool === "traceroute" ? api.traceroute(host) : api.dns(host, record);
    p.then(setOut)
      .catch((e) => setOut(errorMessage(e)))
      .finally(() => setRunning(false));
  };

  const report = () =>
    [
      `Deck network diagnostic report — ${new Date().toLocaleString()}`,
      "",
      ...(checks ?? []).map((c) => `[${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}`),
      typeof speed === "object" && speed ? `\nSpeed: down ${rate(speed.downloadBps)}, up ${rate(speed.uploadBps)}, connect ${speed.latencyMs?.toFixed(0)} ms` : "",
      out ? `\n$ ${tool} ${host}\n${out}` : "",
    ].join("\n");

  return (
    <div className="space-y-4">
      <PageHeader
        title="Network Diagnostics"
        actions={
          <Button
            disabled={!checks}
            onClick={() =>
              exportText("deck-network-report.txt", report())
                .then((p) => p && setMsg(`Saved ${p}`))
                .catch((e) => setMsg(errorMessage(e)))
            }
          >
            Save report
          </Button>
        }
      />
      {msg && <Notice>{msg}</Notice>}
      <Panel
        title="Connectivity"
        actions={
          <Button className="h-7" disabled={checking} onClick={runCheck}>
            <Play /> {checking ? "Checking…" : "Run checks"}
          </Button>
        }
      >
        {!checks ? (
          <Empty>Checks the route, gateway, internet reachability and DNS, in that order, so you can see where a connection breaks.</Empty>
        ) : (
          <ul className="space-y-1.5">
            {checks.map((c) => (
              <li key={c.name} className="flex items-start gap-2.5">
                {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" /> : <CircleX className="mt-0.5 size-4 shrink-0 text-bad" />}
                <span className="w-48 shrink-0 font-medium">{c.name}</span>
                <span className="selectable font-mono text-meta text-fg-2">{c.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Tools">
        <form
          className="mb-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            runTool();
          }}
        >
          <Select label="Tool" value={tool} onChange={setTool} options={[{ value: "ping", label: "Ping" }, { value: "traceroute", label: "Traceroute" }, { value: "dns", label: "DNS lookup" }]} />
          <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="Host name or IP address" aria-label="Host" className="h-8 w-72 rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none" />
          {tool === "dns" && <Select label="Record type" value={record} onChange={setRecord} options={["A", "AAAA", "MX", "TXT", "NS", "CNAME", "SOA", "PTR"].map((r) => ({ value: r, label: r }))} />}
          <Button type="submit" variant="primary" disabled={running || !host.trim()}>
            {running ? "Running…" : "Run"}
          </Button>
        </form>
        {out != null && <pre className="selectable max-h-96 overflow-auto rounded border border-line bg-raised p-3 font-mono text-meta whitespace-pre-wrap">{out}</pre>}
      </Panel>

      <Panel
        title="Speed test"
        meta="Uses speed.cloudflare.com: 25 MB down, 10 MB up"
        actions={
          <Button
            className="h-7"
            disabled={testing}
            onClick={() => {
              setTesting(true);
              api
                .speedTest()
                .then(setSpeed)
                .catch((e) => setSpeed(errorMessage(e)))
                .finally(() => setTesting(false));
            }}
          >
            <Gauge /> {testing ? "Testing…" : "Start"}
          </Button>
        }
      >
        {typeof speed === "string" && <Notice tone="warn">{speed}</Notice>}
        {speed && typeof speed === "object" ? (
          <div className="flex gap-10">
            <Readout value={rate(speed.downloadBps).split(" ")[0]} unit={rate(speed.downloadBps).split(" ")[1]} label="download" />
            <Readout value={rate(speed.uploadBps).split(" ")[0]} unit={rate(speed.uploadBps).split(" ")[1]} label="upload" />
            {speed.latencyMs != null && <Readout value={speed.latencyMs.toFixed(0)} unit="ms" label="connect time" />}
          </div>
        ) : (
          !testing && typeof speed !== "string" && <Empty>Measures throughput to the nearest Cloudflare server. Uses about 35 MB of data.</Empty>
        )}
      </Panel>
    </div>
  );
}
