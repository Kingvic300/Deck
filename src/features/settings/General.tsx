import { useEffect, useState } from "react";
import { FileDown, FileUp, Power } from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Button, Notice, PageHeader, Panel, SettingRow, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { api, errorMessage } from "../../services/api";
import { useSettings } from "../../stores/settings";

export default function General() {
  const { settings, set } = useSettings();
  const [folder, setFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api.downloadFolder().then(setFolder).catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader title="General" />
      {error && <Notice tone="warn">{error}</Notice>}
      <Panel title="Downloads" meta={folder ?? undefined}>
        <SettingRow title="When a download finishes" description="Deck watches your Downloads folder while it runs. Partial files (.part, .crdownload) are ignored until the download completes.">
          <Select
            label="When a download finishes"
            value={settings.downloadAction}
            onChange={(v) => set("downloadAction", v)}
            options={[
              { value: "open", label: "Open it in Deck" },
              { value: "notify", label: "Show a notification" },
              { value: "off", label: "Do nothing" },
            ]}
          />
        </SettingRow>
        <SettingRow title="Keep running in the background" description="Starts Deck hidden when you log in, and closing the window hides it instead of quitting, so downloads open in Deck at any time. Open Deck from your applications menu to bring the window back.">
          <Toggle
            label="Keep running in the background"
            checked={settings.runInBackground}
            onChange={(v) =>
              api
                .backgroundSet(v)
                .then(() => set("runInBackground", v))
                .catch((e) => setError(errorMessage(e)))
            }
          />
        </SettingRow>
      </Panel>
      <Panel title="Updates">
        <SettingRow title="Update Deck automatically" description="Checks GitHub Releases every 6 hours, downloads signed updates in the background and asks before restarting.">
          <Toggle label="Automatic updates" checked={settings.autoUpdate} onChange={(v) => set("autoUpdate", v)} />
        </SettingRow>
      </Panel>
      <Panel title="Move to another computer">
        <SettingRow title="Export settings" description="One file with Deck’s settings, dashboard layout, automation rules, notes, the terminal’s folder history and video resume positions. No passwords are included.">
          <Button
            onClick={() =>
              saveDialog({ defaultPath: `deck-settings-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: "Deck settings", extensions: ["json"] }] })
                .then((p) => p ? api.settingsExport(p.endsWith(".json") ? p : `${p}.json`, { resume: localStorage.getItem("deck:resume") }).then(() => setNote(`Saved to ${p}.`)) : undefined)
                .catch((e) => setError(errorMessage(e)))
            }
          >
            <FileDown /> Export…
          </Button>
        </SettingRow>
        <SettingRow title="Import settings" description="Adds a file exported from Deck on this or another computer. Rules that run programs or copy folders arrive turned off so you can review them first.">
          <Button
            onClick={() =>
              openDialog({ multiple: false, directory: false, filters: [{ name: "Deck settings", extensions: ["json"] }] })
                .then(async (p) => {
                  if (typeof p !== "string") return;
                  const r = await api.settingsImport(p);
                  const b = r.browser as { resume?: string | null } | null;
                  if (b?.resume) localStorage.setItem("deck:resume", b.resume);
                  const parts = [`${r.settings} settings`, `${r.automations} automation rules`, `${r.notes} notes`, r.cdHistory ? "terminal folder history" : null].filter(Boolean).join(", ");
                  setNote(`Imported ${parts}.${r.disabledAutomations ? ` ${r.disabledAutomations} rule${r.disabledAutomations === 1 ? " that runs programs is" : "s that run programs are"} turned off until you review ${r.disabledAutomations === 1 ? "it" : "them"} in Automation.` : ""} Reloading…`);
                  window.setTimeout(() => window.location.reload(), 2500);
                })
                .catch((e) => setError(errorMessage(e)))
            }
          >
            <FileUp /> Import…
          </Button>
        </SettingRow>
        {note && <p className="mt-2 text-meta text-fg-2">{note}</p>}
      </Panel>
      <Panel title="Quit">
        <SettingRow title="Quit Deck" description={settings.runInBackground ? "Stops Deck completely, including the downloads watcher, until you open it again or log in next time." : "Closes Deck. Closing the window does the same."}>
          <Button onClick={() => api.quit()}>
            <Power /> Quit
          </Button>
        </SettingRow>
      </Panel>
    </div>
  );
}
