import { useEffect, useState } from "react";
import { CheckCircle2, CircleDashed, RefreshCw } from "lucide-react";
import { Button, KV, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { isTauri } from "../../services/api";
import { useUpdater } from "../../services/updater";
import { useEnvironment } from "../../stores/environment";
import { installHint } from "../planned/Planned";

function useVersion() {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    import("@tauri-apps/api/app").then(({ getVersion }) => getVersion().then(setV)).catch(() => {});
  }, []);
  return v;
}

export default function About() {
  const version = useVersion();
  const { env, error } = useEnvironment();
  const { state, check } = useUpdater();

  const updateText = {
    idle: null,
    checking: "Checking for updates…",
    latest: "Deck is up to date.",
    downloading: state.kind === "downloading" ? `Downloading ${state.version}${state.progress != null ? ` (${state.progress}%)` : ""}…` : null,
    ready: state.kind === "ready" ? `Deck ${state.version} is ready. Restart from the banner at the top.` : null,
    error: state.kind === "error" ? state.message : null,
  }[state.kind];

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="About Deck" subtitle="Linux desktop control center. MIT licensed." />
      <Panel title="Version">
        <div className="flex items-center gap-4">
          <div>
            <div className="num text-title font-semibold">{version ?? (isTauri ? "…" : "Browser preview")}</div>
            {updateText && <div className={state.kind === "error" ? "text-bad" : "text-fg-2"}>{updateText}</div>}
          </div>
          <Button className="ml-auto" disabled={!isTauri || state.kind === "checking" || state.kind === "downloading"} onClick={() => check(true)}>
            <RefreshCw /> Check for updates
          </Button>
        </div>
      </Panel>
      {error && <Notice tone="warn">{error}</Notice>}
      {!env && !error && isTauri && <Skeleton variant="panels" count={2} />}
      {env && (
        <>
          <Panel title="Detected environment">
            <KV
              rows={[
                ["Distribution", `${env.distro.prettyName} (${env.distro.id}${env.distro.idLike.length ? `, like ${env.distro.idLike.join(" ")}` : ""})`],
                ["Family", env.distro.family],
                ["Kernel", env.kernel],
                ["Architecture", env.arch],
                ["Desktop", `${env.desktop.raw ?? "Unknown"} (${env.desktop.kind})`],
                ["Session", env.desktop.sessionType],
                ["Shell", env.shell],
                ["Package managers", env.packageManagers.map((p) => p.name).join(", ") || "None found"],
                ["Init system", env.capabilities.systemd ? "systemd" : "Not systemd"],
                ["Sensors", `${env.capabilities.hwmonSensors} hwmon chips, ${env.capabilities.thermalZones} thermal zones`],
                ["CPU frequency", env.capabilities.cpufreq ? "cpufreq available" : "Not exposed"],
                ["Pressure stall info", env.capabilities.pressureStall ? "Available" : "Not available"],
                ["Battery", env.capabilities.battery ? "Present" : "None"],
              ]}
            />
          </Panel>
          <Panel title="System tools">
            <p className="mb-2 text-fg-2">Deck uses these programs when they are installed. Modules that need a missing tool explain how to install it.</p>
            <ul className="grid grid-cols-1 gap-x-6 lg:grid-cols-2">
              {env.tools.map((t) => (
                <li key={t.name} className="flex items-center gap-2.5 border-b border-line-soft py-1.5">
                  {t.path ? <CheckCircle2 className="size-4 shrink-0 text-ok" /> : <CircleDashed className="size-4 shrink-0 text-fg-3" />}
                  <code className="font-mono text-meta">{t.name}</code>
                  <span className="truncate text-fg-3">{t.purpose}</span>
                  {!t.path && <code className="selectable ml-auto shrink-0 font-mono text-meta text-fg-3">{installHint(t, env)}</code>}
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
    </div>
  );
}
