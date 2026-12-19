import { Command } from "lucide-react";
import { openPalette } from "../../components/CommandPalette";
import { Button, Kbd, Notice, PageHeader, Panel } from "../../components/ui";

export default function CommandCenter() {
  return (
    <div>
      <PageHeader
        title="Command Center"
        subtitle="Jump to any module or run an action from the keyboard."
        actions={
          <Button variant="primary" onClick={openPalette}>
            <Command /> Open
          </Button>
        }
      />
      <Panel title="Shortcuts">
        <ul className="space-y-2">
          <li className="flex items-center gap-3">
            <span className="flex gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>Space</Kbd>
            </span>
            <span className="text-fg-2">or</span>
            <span className="flex gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>K</Kbd>
            </span>
            <span className="text-fg-2">Open the Command Center from anywhere in Deck</span>
          </li>
          <li className="flex items-center gap-3">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <Kbd>Enter</Kbd>
            <span className="text-fg-2">Pick a result</span>
          </li>
          <li className="flex items-center gap-3">
            <span className="flex gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>F</Kbd>
            </span>
            <span className="text-fg-2">Jump to the filter box on the page you are on</span>
          </li>
          <li className="flex items-center gap-3">
            <span className="flex gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>B</Kbd>
            </span>
            <span className="text-fg-2">Pin the sidebar open, or back to icons that open on hover</span>
          </li>
        </ul>
      </Panel>
      <div className="mt-4">
        <Notice>
          One box searches modules, actions, installed apps, files and folders in your home, running processes, listening ports, installed packages and your automation rules. Start with / for files only, : for ports, @ for processes or &gt; for actions. Actions that change something ask for a second Enter.
        </Notice>
      </div>
    </div>
  );
}
