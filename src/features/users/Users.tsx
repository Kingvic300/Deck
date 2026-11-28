// Users and groups: who can log in, administrator rights, passwords, new users, automatic login.
// Every change asks for your password (Polkit).
import { useState } from "react";
import { KeyRound, ShieldCheck, UserPlus } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { ConfirmDialog, Modal } from "../../components/dialog";
import type { UsersInfo } from "../../types/system";

type User = UsersInfo["users"][number];

export default function Users() {
  const { data, error, refresh } = usePoll(api.users, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [pw, setPw] = useState<User | null>(null);
  const [adding, setAdding] = useState(false);
  const [demote, setDemote] = useState<User | null>(null);

  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Users"
        subtitle={`${data.users.length} ${data.users.length === 1 ? "person" : "people"} can log in · administrators are in the ${data.adminGroup} group`}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <UserPlus /> Add user
          </Button>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel>
        <ul className="divide-y divide-line-soft">
          {data.users.map((u) => (
            <li key={u.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-raised font-semibold text-fg-2 uppercase">{(u.fullName ?? u.name).slice(0, 1)}</span>
              <span className="min-w-0 flex-1 basis-48">
                <span className="block truncate font-medium">
                  {u.fullName ?? u.name} {u.current && <span className="text-meta font-normal text-accent">you</span>}
                </span>
                <span className="block truncate font-mono text-meta text-fg-3">
                  {u.name} · {u.home}
                </span>
              </span>
              <label className="flex items-center gap-2 text-fg-2" title={`Member of ${data.adminGroup}: can install software and change system settings`}>
                <Toggle label={`Administrator: ${u.name}`} checked={u.admin} onChange={(on) => (on ? run(api.userAdmin(u.name, true), `${u.name} is now an administrator.`) : setDemote(u))} />
                <ShieldCheck className={cx("size-4", u.admin ? "text-accent" : "text-fg-3")} /> Administrator
              </label>
              {data.autologinSupported && (
                <label className="flex items-center gap-2 text-fg-2" title="Log in without a password when the computer starts">
                  <Toggle label={`Automatic login: ${u.name}`} checked={u.autologin} onChange={(on) => run(api.userAutologin(on ? u.name : null), on ? `${u.name} logs in automatically at startup.` : "Automatic login is off.")} /> Auto login
                </label>
              )}
              <Button className="h-7" onClick={() => setPw(u)}>
                <KeyRound /> Password
              </Button>
            </li>
          ))}
        </ul>
        {!data.autologinSupported && <p className="mt-2 text-meta text-fg-3">Automatic login can be set here with the LightDM or SDDM login screen{data.displayManager ? `; this computer uses ${data.displayManager}` : ""}.</p>}
        {data.autologinLocked && <p className="mt-2 text-meta text-warn">Automatic login is set in {data.displayManager === "sddm" ? "/etc/sddm.conf" : "/etc/lightdm/lightdm.conf"}, which overrides Deck. Change it there.</p>}
      </Panel>
      {pw && <PasswordDialog user={pw} onClose={() => setPw(null)} onDone={() => setMsg({ tone: "info", text: `Password changed for ${pw.name}.` })} />}
      {adding && <AddUserDialog onClose={() => setAdding(false)} onDone={(n) => { setMsg({ tone: "info", text: `${n} can now log in.` }); refresh(); }} />}
      {demote && (
        <ConfirmDialog
          title={`Remove administrator rights from ${demote.name}?`}
          body={demote.current ? "You will no longer be able to install software or change system settings, including undoing this, unless another administrator does it." : `${demote.name} will no longer be able to install software or change system settings.`}
          confirm="Remove rights"
          danger
          onClose={() => setDemote(null)}
          onConfirm={() => run(api.userAdmin(demote.name, false), `${demote.name} is now a standard user.`)}
        />
      )}
    </div>
  );
}

const field = "h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 focus-visible:border-accent focus-visible:outline-none";

function PasswordDialog({ user, onClose, onDone }: { user: User; onClose: () => void; onDone: () => void }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = a.length > 0 && a.length < 6 ? "Use at least 6 characters." : b && a !== b ? "The passwords do not match." : null;
  const submit = () => {
    setBusy(true);
    api
      .userPassword(user.name, a)
      .then(() => {
        onDone();
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title={`New password for ${user.fullName ?? user.name}`} onClose={onClose}>
      <div className="space-y-3">
        <input autoFocus type="password" placeholder="New password" value={a} onChange={(e) => setA(e.target.value)} className={field} />
        <input type="password" placeholder="Type it again" value={b} onChange={(e) => setB(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !problem && a === b && a && !busy && submit()} className={field} />
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error ?? problem}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !a || a !== b || !!problem} onClick={submit}>
          {busy ? "Saving…" : "Change password"}
        </Button>
      </div>
    </Modal>
  );
}

function AddUserDialog({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const [full, setFull] = useState("");
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [pw, setPw] = useState("");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Suggest a user name from the full name until the user types one.
  const suggested = full.toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").trim().split(/\s+/)[0] ?? "";
  const user = touched ? name : suggested;
  const valid = /^[a-z_][a-z0-9_-]{0,31}$/.test(user) && pw.length >= 6;
  const submit = () => {
    setBusy(true);
    api
      .userAdd(user, full.trim(), pw, admin)
      .then(() => {
        onDone(user);
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title="Add a user" onClose={onClose}>
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">Full name</span>
          <input autoFocus value={full} onChange={(e) => setFull(e.target.value)} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">User name (lowercase, used to log in)</span>
          <input
            value={user}
            onChange={(e) => {
              setTouched(true);
              setName(e.target.value);
            }}
            className={cx(field, "font-mono")}
            spellCheck={false}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">Password (6 characters or more)</span>
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} className={field} />
        </label>
        <label className="flex items-center gap-2 text-fg-2">
          <Toggle label="Administrator" checked={admin} onChange={setAdmin} /> Administrator (can install software and change system settings)
        </label>
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !valid} onClick={submit}>
          {busy ? "Adding…" : "Add user"}
        </Button>
      </div>
    </Modal>
  );
}
