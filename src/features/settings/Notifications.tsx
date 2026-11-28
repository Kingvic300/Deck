import { useEffect } from "react";
import { Bell } from "lucide-react";
import { api } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { useSettings } from "../../stores/settings";
import { Button, Empty, PageHeader, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { fmtDate } from "../../utils/format";

export default function Notifications() {
  const { settings, set } = useSettings();
  const { data, refresh } = usePoll(api.notifications, { interval: 10000 });
  useEffect(() => {
    api.notificationsRead().catch(() => {});
    window.dispatchEvent(new Event("deck:notifications-read"));
  }, [data?.length]);
  return (
    <div className="space-y-4">
      <PageHeader title="Notifications" subtitle="Alerts from automation rules, backups and Deck itself." />
      <Panel>
        <SettingRow title="Show desktop notifications" description="Alerts also appear as pop-ups from your desktop (notify-send). They are always kept in the list below.">
          <Toggle label="Desktop notifications" checked={settings.desktopNotifications} onChange={(v) => set("desktopNotifications", v)} />
        </SettingRow>
        <SettingRow title="Device alerts" description="Wi-Fi connecting or dropping, Bluetooth devices connecting or disconnecting, a Bluetooth battery at 20% or below, and sound switching to a headset.">
          <Toggle label="Device alerts" checked={settings.deviceAlerts} onChange={(v) => set("deviceAlerts", v)} />
        </SettingRow>
        <SettingRow title="Alert rules" description="Low disk space, temperature, failed services and others are rules in Automation, where you can change thresholds or turn them off.">
          <Button onClick={() => navigate("automation")}>Open Automation</Button>
        </SettingRow>
        <SettingRow title="Test" description="Send a test notification.">
          <Button onClick={() => api.notificationsTest().then(refresh)}>
            <Bell /> Send test
          </Button>
        </SettingRow>
      </Panel>
      <Panel title="Recent" actions={data?.length ? <Button className="h-7" variant="ghost" onClick={() => api.notificationsClear().then(refresh)}>Clear all</Button> : null}>
        {!data ? (
          <Skeleton count={5} />
        ) : data.length === 0 ? (
          <Empty>No notifications.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.map((n) => (
              <li key={n.id} className="py-2.5">
                <div className="flex items-baseline gap-3">
                  <span className="font-medium">{n.title}</span>
                  <span className="text-meta text-fg-3">{n.source}</span>
                  <span className="num ml-auto text-meta text-fg-3">{fmtDate(n.at)}</span>
                </div>
                <p className="text-fg-2">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
