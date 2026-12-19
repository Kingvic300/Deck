// File Manager sidebar: network shares (SFTP, SMB, FTP, WebDAV) and disk images, plus the
// "Connect to server" dialog.
import { useState } from "react";
import { Disc, Eject, Globe, Plus, Server } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { Select } from "../../components/Select";

export function NetworkPlaces({ current, onGo }: { current: string | null; onGo: (p: string) => void }) {
  const { data, refresh } = usePoll(api.shares, { interval: 10000 });
  const [connect, setConnect] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shares, images] = data ?? [[], []];
  const item = "group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left";
  return (
    <div>
      <ul className="mt-0.5 flex flex-col gap-0.5">
        {shares.map((s) => (
          <li key={s.path}>
            <div className={cx(item, current?.startsWith(s.path) ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover")}>
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5" title={s.uri ?? s.path} onClick={() => onGo(s.path)}>
                <Server className="size-4 shrink-0 text-fg-3" />
                <span className="truncate">{s.label}</span>
              </button>
              {s.uri && (
                <button type="button" aria-label={`Disconnect ${s.label}`} title="Disconnect" className="text-fg-3 opacity-0 group-hover:opacity-100 hover:text-fg" onClick={() => api.shareDisconnect(s.uri!).then(refresh).catch((e) => setError(errorMessage(e)))}>
                  <Eject className="size-3.5" />
                </button>
              )}
            </div>
          </li>
        ))}
        {images.map((i) => (
          <li key={i.device}>
            <div className={cx(item, i.mount && current?.startsWith(i.mount) ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover")}>
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5" title={`${i.file} (${i.device})`} onClick={() => i.mount && onGo(i.mount)}>
                <Disc className="size-4 shrink-0 text-fg-3" />
                <span className="truncate">{i.file.split("/").pop()}</span>
              </button>
              <button type="button" aria-label="Eject disk image" title="Eject" className="text-fg-3 opacity-0 group-hover:opacity-100 hover:text-fg" onClick={() => api.imageEject(i.device).then(refresh).catch((e) => setError(errorMessage(e)))}>
                <Eject className="size-3.5" />
              </button>
            </div>
          </li>
        ))}
        <li>
          <button type="button" title="Open an SFTP, SMB, FTP or WebDAV share" className={cx(item, "text-fg-3 hover:bg-hover hover:text-fg")} onClick={() => setConnect(true)}>
            <Plus className="size-4 shrink-0" /> Connect to server…
          </button>
        </li>
      </ul>
      {error && <p className="px-2.5 text-meta text-bad">{error}</p>}
      {connect && (
        <ConnectDialog
          onClose={() => setConnect(false)}
          onConnected={(p) => {
            refresh();
            onGo(p);
          }}
        />
      )}
    </div>
  );
}

const KINDS = [
  { value: "sftp", label: "SFTP (SSH)", hint: "Linux servers, NAS" },
  { value: "smb", label: "Windows share (SMB)", hint: "Windows PCs, NAS" },
  { value: "ftp", label: "FTP", hint: "" },
  { value: "davs", label: "WebDAV (HTTPS)", hint: "Nextcloud, ownCloud" },
];

function ConnectDialog({ onClose, onConnected }: { onClose: () => void; onConnected: (path: string) => void }) {
  const [kind, setKind] = useState("sftp");
  const [host, setHost] = useState("");
  const [folder, setFolder] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unknownHost, setUnknownHost] = useState<string | null>(null);

  const h = host.trim().replace(/^[a-z]+:\/\//, "").replace(/\/+$/, "");
  const uri = h ? `${kind}://${kind !== "smb" && user ? `${encodeURIComponent(user)}@` : ""}${h}${folder ? `/${folder.replace(/^\/+/, "")}` : ""}` : "";
  const submit = (trustHost = false) => {
    setBusy(true);
    setError(null);
    api
      .shareConnect(uri, { user: user || undefined, password: password || undefined, domain: domain || undefined, trustHost })
      .then((p) => {
        onConnected(p);
        onClose();
      })
      .catch((e) => {
        const m = errorMessage(e);
        if (m.startsWith("UNKNOWN_HOST")) setUnknownHost(m.replace("UNKNOWN_HOST", "").trim());
        else setError(m);
        setBusy(false);
      });
  };
  const field = "h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 focus-visible:border-accent focus-visible:outline-none";

  if (unknownHost != null)
    return (
      <Modal title="Trust this server?" onClose={onClose}>
        <p className="mb-2 text-fg-2">This computer has not connected to {h} before, so its identity cannot be checked yet. Connect only if you expected this server.</p>
        {unknownHost && <p className="mb-4 font-mono text-meta break-all text-fg-3">{unknownHost}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              setUnknownHost(null);
              submit(true);
            }}
          >
            Trust and connect
          </Button>
        </div>
      </Modal>
    );

  return (
    <Modal title="Connect to server" onClose={onClose}>
      <div className="space-y-3">
        <Select label="Type" value={kind} onChange={setKind} options={KINDS} className="w-full" />
        <div className="grid grid-cols-[2fr_1fr] gap-2">
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Server</span>
            <input autoFocus value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.10 or nas.local" className={cx(field, "font-mono")} spellCheck={false} />
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">{kind === "smb" ? "Share" : "Folder (optional)"}</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={kind === "smb" ? "media" : "/home/me"} className={cx(field, "font-mono")} spellCheck={false} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">User name</span>
            <input value={user} onChange={(e) => setUser(e.target.value)} className={field} spellCheck={false} />
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Password {kind === "sftp" && "(blank for SSH keys)"}</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && uri && !busy && submit()} className={field} />
          </label>
        </div>
        {kind === "smb" && (
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Domain or workgroup (optional)</span>
            <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="WORKGROUP" className={field} />
          </label>
        )}
        {uri && (
          <p className="flex items-center gap-1.5 font-mono text-meta text-fg-3">
            <Globe className="size-3.5" /> {uri}
          </p>
        )}
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error}
      </p>
      <p className="text-meta text-fg-3">The share opens as a folder; Deck does not store the password.</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !uri || (kind === "smb" && !folder)} onClick={() => submit()}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </div>
    </Modal>
  );
}
