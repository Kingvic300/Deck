import { PageHeader, Panel, SettingRow, Toggle } from "../../components/ui";
import { useSettings } from "../../stores/settings";

export default function General() {
  const { settings, set } = useSettings();
  return (
    <div className="max-w-3xl">
      <PageHeader title="General" />
      <Panel>
        <SettingRow title="Update Deck automatically" description="Checks GitHub Releases every 6 hours, downloads signed updates in the background and asks before restarting.">
          <Toggle label="Automatic updates" checked={settings.autoUpdate} onChange={(v) => set("autoUpdate", v)} />
        </SettingRow>
      </Panel>
    </div>
  );
}
