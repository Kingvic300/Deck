// Sharing with devices on the same network. Off until turned on. The other device runs Deck or
// rustyfiles; files go encrypted straight from one to the other.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Eye, Gauge, Laptop, Send, ShieldCheck, X } from "lucide-react";
import { files, type NearbyOffer, type NearbyState } from "../../services/files";
import { errorMessage, isTauri } from "../../services/api";
import { Button, Toggle } from "../../components/ui";
import { ConfirmDialog, Modal } from "../../components/dialog";
import { Select } from "../../components/Select";
import { toast } from "../../components/Toast";
import { useSettings } from "../../stores/settings";
import { bytes, rate } from "../../utils/format";
import { JobBar } from "./Jobs";
import { showInFiles } from "./tabs";

type Moving = { transfer: number; title: string; done: number; total: number };
type S = { state: NearbyState | null; offers: NearbyOffer[]; code: { peer: string; code: string } | null; moving: Moving[]; speeds: Record<string, string>; problem: string | null };

let s: S = { state: null, offers: [], code: null, moving: [], speeds: {}, problem: null };
const subs = new Set<() => void>();
const set = (p: Partial<S>) => {
  s = { ...s, ...p };
  subs.forEach((f) => f());
};
const useNearby = () => useSyncExternalStore((cb) => (subs.add(cb), () => void subs.delete(cb)), () => s);
const warn = (e: unknown) => toast(errorMessage(e), { tone: "warn" });
const refresh = () => files.nearby().then((state) => set({ state }), () => {});
const peerName = (id: string) => [...(s.state?.peers ?? []), ...(s.state?.trusted ?? [])].find((p) => p.id === id)?.name ?? "The other device";

let started = false;
/** Listens for offers wherever the user is in Deck. */
export function startNearby() {
  if (started || !isTauri) return;
  started = true;
  refresh();
  files.onNearby((e) => {
    if (e.kind === "peers") {
      if (s.state) set({ state: { ...s.state, peers: e.peers } });
      refresh(); // the trusted list can change with it
    } else if (e.kind === "offer") set({ offers: [...s.offers, e.offer] });
    else if (e.kind === "receiving") set({ moving: [...s.moving, { transfer: e.offer.transfer, title: `From ${e.offer.from}`, done: 0, total: e.offer.bytes }] });
    else if (e.kind === "progress") {
      const known = s.moving.some((m) => m.transfer === e.transfer);
      const list = known ? s.moving : [...s.moving, { transfer: e.transfer, title: "Sharing files", done: 0, total: 0 }];
      set({ moving: list.map((m) => (m.transfer === e.transfer ? { ...m, done: e.done, total: e.total } : m)) });
    } else if (e.kind === "finished") {
      set({ moving: s.moving.filter((m) => m.transfer !== e.transfer), offers: s.offers.filter((o) => o.transfer !== e.transfer) });
      if (e.ok && e.paths.length) toast(`Received ${e.paths.length === 1 ? e.paths[0].split("/").pop() : `${e.paths.length} items`}.`, { ms: 9000, action: { label: "Show", run: () => s.state && showInFiles(s.state.inbox) } });
      else if (e.ok) toast("Files sent.");
      else if (!e.cancelled) toast(`Sharing failed: ${e.error ?? "the connection was lost"}`, { tone: "warn" });
    } else if (e.kind === "code") set({ code: e });
    else if (e.kind === "paired") {
      set({ code: null });
      toast(e.ok ? `${peerName(e.peer)} is now trusted.` : "The devices were not paired.", { tone: e.ok ? "info" : "warn" });
      refresh();
    } else if (e.kind === "visibility") {
      if (s.state) set({ state: { ...s.state, visibility: e.visibility } });
    } else if (e.kind === "speed") set({ speeds: { ...s.speeds, [e.peer]: e.ok ? `↑ ${rate(e.up)} · ↓ ${rate(e.down)} · ${e.rtt} ms` : (e.error ?? "The test failed") } });
    else if (e.kind === "status") set({ problem: e.problem });
  });
}

/** Offers and pairing codes; always mounted. */
export function NearbyQuestions() {
  const { offers, code } = useNearby();
  useEffect(startNearby, []);
  const o = offers[0];
  const answer = (yes: boolean) => {
    set({ offers: s.offers.filter((x) => x !== o) });
    if (yes) set({ moving: [...s.moving, { transfer: o.transfer, title: `From ${o.from}`, done: 0, total: o.bytes }] });
    files.nearbyDo(yes ? "accept" : "reject", { number: o.id }).catch(warn);
  };
  return (
    <>
      {o && (
        <div role="dialog" aria-label={`${o.from} wants to send you files`} className="fixed right-5 bottom-5 z-50 w-88 rounded-xl border border-line-strong bg-surface p-4 shadow-2xl shadow-black/50">
          <div className="mb-1 flex items-center gap-2 text-meta text-fg-3">
            <Send className="size-4 text-accent" /> Network sharing
          </div>
          <div className="font-semibold">{o.from} wants to send you files</div>
          <div className="truncate text-fg-2" title={o.names.join("\n")}>
            {o.names[0]}
            {o.names.length > 1 && ` and ${o.names.length - 1} more`} · {bytes(o.bytes)}
          </div>
          <div className="text-meta text-fg-3">{o.trusted ? "A device you trust." : "Not paired: its name can’t be verified."} Files go to Downloads.</div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button className="justify-center" onClick={() => answer(false)}>
              Decline
            </Button>
            <Button className="justify-center" variant="primary" onClick={() => answer(true)}>
              Accept
            </Button>
          </div>
        </div>
      )}
      {code && (
        <ConfirmDialog
          title={`Pair with ${peerName(code.peer)}`}
          body={
            <>
              Both devices must show this code: <strong className="selectable block py-3 text-center font-mono text-readout tracking-widest text-fg">{code.code}</strong> If the other one shows something else, cancel.
            </>
          }
          confirm="The codes match"
          onConfirm={() => {
            set({ code: null });
            files.nearbyDo("confirm", { id: code.peer, yes: true }).catch(warn);
          }}
          onClose={() => {
            // Runs after "The codes match" too; then the code is already gone.
            if (!s.code) return;
            set({ code: null });
            files.nearbyDo("confirm", { id: code.peer, yes: false }).catch(warn);
          }}
        />
      )}
    </>
  );
}

/** Settings and devices; with `send`, a click on a device sends those files. */
export function NearbyDialog({ send, onClose }: { send: string[]; onClose: () => void }) {
  const { settings, set: setSetting } = useSettings();
  const { state, moving, speeds, problem } = useNearby();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    startNearby();
    refresh();
  }, []);
  const turn = (on: boolean) => {
    setBusy(true);
    files
      .nearbyEnable(on)
      .then((st) => (set({ state: st, problem: null }), setSetting("nearbyEnabled", on)))
      .catch(warn)
      .finally(() => setBusy(false));
  };
  const act = (a: Parameters<typeof files.nearbyDo>[0], id: string) => files.nearbyDo(a, { id }).then(refresh).catch(warn);
  const peers = state?.peers ?? [];
  const away = (state?.trusted ?? []).filter((t) => !peers.some((p) => p.id === t.id));
  const box = "flex items-center gap-3 rounded-lg border border-line px-3 py-2.5";
  return (
    <Modal wide title={send.length ? `Send ${send.length === 1 ? `“${send[0].split("/").pop()}”` : `${send.length} items`}` : "Network sharing"} onClose={onClose}>
      <div className="space-y-2">
        <div className={box}>
          <Send className="size-4 text-fg-3" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">Use network sharing</div>
            <div className="text-meta text-fg-3">Devices with Deck or rustyfiles on this network find each other. Files go encrypted straight between them.</div>
          </div>
          <Toggle label="Use network sharing" checked={!!state?.on} onChange={(v) => !busy && turn(v)} />
        </div>
        {state?.on && (
          <>
            <div className={box}>
              <Eye className="size-4 text-fg-3" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">Who can see this computer</div>
                <div className="text-meta text-fg-3">Everyone lasts 10 minutes, then it goes back to trusted devices.</div>
              </div>
              <Select
                label="Who can see this computer"
                className="w-52"
                value={state.visibility === "everyone" ? "everyone" : "trusted"}
                onChange={(v) => files.nearbyDo<NearbyState>("visibility", { id: v }).then((st) => set({ state: st }), warn)}
                options={[{ value: "trusted", label: "Trusted devices" }, { value: "everyone", label: "Everyone (10 minutes)" }]}
              />
            </div>
            <div className={box}>
              <Check className="size-4 text-fg-3" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">Take files from trusted devices without asking</div>
                <div className="text-meta text-fg-3">They go to {state.inbox}. Counts from the next time sharing starts.</div>
              </div>
              <Toggle label="Take files from trusted devices without asking" checked={settings.nearbyAutoAccept} onChange={(v) => setSetting("nearbyAutoAccept", v)} />
            </div>
          </>
        )}
      </div>
      {problem && <p className="mt-3 text-warn">Other devices cannot be found: {problem}</p>}
      {moving.map((m) => (
        <div key={m.transfer} className="mt-3 flex items-center gap-3">
          <span className="shrink-0">{m.title}</span>
          <JobBar value={m.total ? (m.done / m.total) * 100 : null} className="flex-1" />
          <span className="num shrink-0 text-meta text-fg-3">
            {bytes(m.done)} of {bytes(m.total)}
          </span>
          <button type="button" aria-label="Cancel" title="Cancel" onClick={() => files.nearbyDo("cancel", { number: m.transfer }).catch(warn)} className="text-fg-3 hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
      ))}
      {state?.on && (
        <>
          <h3 className="mt-5 mb-2 font-semibold">Nearby devices</h3>
          <ul className="space-y-2">
            {!peers.length && <li className="text-fg-3">Looking for devices. Open network sharing on the other device and let everyone see it.</li>}
            {peers.map((p) => (
              <li key={p.id} className={box}>
                {p.trusted ? <ShieldCheck className="size-4 text-ok" /> : <Laptop className="size-4 text-fg-3" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{p.name}</div>
                  <div className="num truncate text-meta text-fg-3">{[p.os, p.trusted ? "trusted" : "not paired", p.link, speeds[p.id] ?? (p.estimate ? `≈ ${rate(p.estimate)}` : "")].filter(Boolean).join(" · ")}</div>
                </div>
                <Button variant="ghost" title="Measure the speed to this device" onClick={() => (set({ speeds: { ...s.speeds, [p.id]: "Testing…" } }), act("speed", p.id))}>
                  <Gauge /> Test
                </Button>
                {!p.trusted ? <Button onClick={() => act("pair", p.id)}>Pair</Button> : !send.length && <Button onClick={() => act("forget", p.id)}>Forget</Button>}
                {send.length > 0 && (
                  <Button
                    variant="primary"
                    onClick={() =>
                      files.nearbyDo<number>("send", { id: p.id, paths: send }).then((transfer) => {
                        set({ moving: [...s.moving.filter((m) => m.transfer !== transfer), { transfer, title: `To ${p.name}`, done: 0, total: 0 }] });
                        toast(`Waiting for ${p.name} to accept.`);
                      }, warn)
                    }
                  >
                    Send
                  </Button>
                )}
              </li>
            ))}
            {away.map((p) => (
              <li key={p.id} className={box}>
                <ShieldCheck className="size-4 text-fg-3" />
                <div className="min-w-0 flex-1 truncate text-fg-2">
                  {p.name} <span className="text-meta text-fg-3">trusted, not here now</span>
                </div>
                <Button onClick={() => act("forget", p.id)}>Forget</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
