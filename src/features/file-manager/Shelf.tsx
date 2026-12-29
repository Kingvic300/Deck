// The shelf: things picked up in several folders, to put down together somewhere else.
import { useState } from "react";
import { Copy, FolderInput, Inbox, X } from "lucide-react";
import { Button, cx } from "../../components/ui";
import { canDrop, dragData, dropped, putInto, warn } from "./actions";
import { isReal, locationName } from "./locations";
import { iconFor } from "./icons";
import { addToShelf, removeFromShelf, useShelf } from "./store";
import { baseName } from "./tabs";

export function Shelf({ here }: { here: string | null }) {
  const list = useShelf();
  const [over, setOver] = useState(false);
  if (!list.length) return null;
  const put = (copy: boolean) =>
    putInto(list, here!, copy)
      .then(() => !copy && removeFromShelf())
      .catch(warn);
  const to = here && isReal(here) ? here : null;
  return (
    <section
      aria-label="Shelf"
      className={cx("mt-2 flex h-14 shrink-0 items-center gap-3 rounded-xl border bg-bg px-3", over ? "border-accent" : "border-line")}
      onDragOver={(e) => {
        if (!canDrop(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        addToShelf(dropped(e).filter(isReal));
      }}
    >
      <span className="flex shrink-0 cursor-grab items-center gap-2 font-medium" draggable onDragStart={(e) => dragData(e, list)} title="Drag this to put everything down">
        <Inbox className="size-4 text-accent" /> Shelf <span className="num text-meta font-normal text-fg-3">{list.length}</span>
      </span>
      <ul className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {list.map((p) => {
          const Icon = iconFor({ kind: "file", targetIsDir: false, name: baseName(p) });
          return (
            <li key={p} draggable onDragStart={(e) => dragData(e, [p])} title={p} className="flex h-8 max-w-48 shrink-0 items-center gap-1.5 rounded-md border border-line pl-2">
              <Icon className="size-3.5 shrink-0 text-fg-3" />
              <span className="truncate">{baseName(p)}</span>
              <button type="button" aria-label={`Take ${baseName(p)} off the shelf`} onClick={() => removeFromShelf([p])} className="grid size-7 shrink-0 place-items-center text-fg-3 hover:text-fg">
                <X className="size-3" />
              </button>
            </li>
          );
        })}
      </ul>
      <Button disabled={!to} title={to ? `Copy to ${locationName(to)}` : "Open a folder first"} onClick={() => put(true)}>
        <Copy /> Copy here
      </Button>
      <Button disabled={!to} title={to ? `Move to ${locationName(to)}` : "Open a folder first"} onClick={() => put(false)}>
        <FolderInput /> Move here
      </Button>
      <Button variant="ghost" onClick={() => removeFromShelf()}>
        Clear
      </Button>
    </section>
  );
}
