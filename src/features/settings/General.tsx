import { useEffect, useState } from "react";
import { Power } from "lucide-react";
import { Button, Notice, PageHeader, Panel, SettingRow, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { api, errorMessage } from "../../services/api";
import { useSettings } from "../../stores/settings";

export default function General() {
  const { settings, set } = useSettings();
  const [folder, setFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
