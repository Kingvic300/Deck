// The file manager's own settings.
import { useSettings } from "../../stores/settings";
import type { Settings } from "../../services/api";
import { navigate } from "../../hooks/useRoute";
import { Button, SettingRow, Toggle } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { Select } from "../../components/Select";
import { warn } from "./actions";

type Switch = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];
const SWITCHES: { key: Switch; title: string; text: string }[] = [
  { key: "filesRestoreTabs", title: "Open the tabs of last time", text: "Folders and files that were open come back when Deck starts." },
  { key: "filesSingleClick", title: "Open with a single click", text: "Hold Ctrl or Shift to select instead." },
  { key: "filesFullDates", title: "Always show full dates", text: "Instead of “5 d ago” for the last month." },
  { key: "filesShowHidden", title: "Show hidden files", text: "Names that begin with a dot. Ctrl H switches this too." },
  { key: "filesGit", title: "Git status", text: "The branch, and what changed, in folders that are in a repository." },
];

export function FilesSettings({ onRules, onNearby, onClose }: { onRules: () => void; onNearby: () => void; onClose: () => void }) {
  const { settings, set } = useSettings();
  return (
    <Modal wide title="File manager settings" onClose={onClose}>
      {SWITCHES.map((s) => (
        <SettingRow key={s.key} title={s.title} description={s.text}>
          <Toggle label={s.title} checked={settings[s.key]} onChange={(v) => set(s.key, v).catch(warn)} />
        </SettingRow>
      ))}
      <SettingRow title="Copy speed" description="Slower copies leave the disk free for other work.">
        <Select label="Copy speed" value={settings.filesSpeedLimit} onChange={(v) => set("filesSpeedLimit", v).catch(warn)} options={[{ value: 0, label: "As fast as it goes" }, ...[10, 25, 50, 100, 250].map((v) => ({ value: v, label: `Up to ${v} MB/s` }))]} />
      </SettingRow>
      <SettingRow title="Views kept for folders" description={`${Object.keys(settings.filesFolderViews).length} folders have a view of their own.`}>
        <Button disabled={!Object.keys(settings.filesFolderViews).length} onClick={() => set("filesFolderViews", {}).catch(warn)}>
          Forget them
        </Button>
      </SettingRow>
      <SettingRow title="Folder rules" description="Sort, tag or clear files by name, size and age.">
        <Button onClick={onRules}>Edit rules</Button>
      </SettingRow>
      <SettingRow title="Network sharing" description="Send files to other computers on this network.">
        <Button onClick={onNearby}>Devices</Button>
      </SettingRow>
      <SettingRow title="Colours" description="Colour themes are in Deck’s own settings and change the whole app.">
        <Button onClick={() => navigate("settings-appearance")}>Appearance</Button>
      </SettingRow>
    </Modal>
  );
}
