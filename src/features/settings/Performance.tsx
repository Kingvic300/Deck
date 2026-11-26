import { Select } from "../../components/Select";
import { PageHeader, Panel, SettingRow, Toggle } from "../../components/ui";
import { useSettings } from "../../stores/settings";

const INTERVALS = [500, 1000, 2000, 3000, 5000, 10000, 30000];

export default function Performance() {
  const { settings, set } = useSettings();
  return (
    <div className="max-w-3xl">
      <PageHeader title="Performance" subtitle="Deck samples the system from one background thread. Longer intervals use less CPU." />
      <Panel>
        <SettingRow title="Monitoring interval" description="How often CPU, memory, disk, network and sensors are read.">
          <Select
            label="Monitoring interval"
            value={settings.monitorIntervalMs}
            onChange={(v) => set("monitorIntervalMs", v)}
            options={INTERVALS.map((ms) => ({ value: ms, label: ms < 1000 ? `${ms} ms` : `${ms / 1000} s` }))}
            className="w-28"
          />
        </SettingRow>
        <SettingRow
          title="Monitor in the background"
          description="Keep sampling while Deck is minimized or hidden. Off by default: Deck uses no CPU for monitoring when you are not looking at it."
        >
          <Toggle label="Background monitoring" checked={settings.backgroundMonitoring} onChange={(v) => set("backgroundMonitoring", v)} />
        </SettingRow>
      </Panel>
    </div>
  );
}
