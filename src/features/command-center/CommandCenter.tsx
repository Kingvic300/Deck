import { Command } from "lucide-react";
import { openPalette } from "../../components/CommandPalette";
import { Button, Kbd, Notice, PageHeader, Panel } from "../../components/ui";

export default function CommandCenter() {
  return (
    <div className="max-w-3xl">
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
        </ul>
      </Panel>
      <div className="mt-4">
        <Notice>
          Today it opens modules and switches the theme. File, application, package, process and port search are added as those modules ship (roadmap phase 9).
        </Notice>
      </div>
    </div>
  );
}
