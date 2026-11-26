import { Shell } from "./layouts/Shell";
import { SettingsProvider } from "./stores/settings";
import { UpdaterProvider } from "./services/updater";

export default function App() {
  return (
    <SettingsProvider>
      <UpdaterProvider>
        <Shell />
      </UpdaterProvider>
    </SettingsProvider>
  );
}
