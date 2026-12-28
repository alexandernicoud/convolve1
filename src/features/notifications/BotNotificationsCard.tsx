import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  notificationsApi,
  type BotNotificationPreferences,
  type NotificationCategory,
  type NotificationChannelToggles,
} from "@/lib/api";
import { SegmentedControl } from "@/features/workspace/fields";
import { WorkspaceInfo } from "@/features/workspace/info";
import { workspaceSurface } from "@/features/workspace/layout";
import { ToggleSwitch } from "./NotificationPreferencesCard";

const PRIMARY_ORDER: NotificationCategory[] = [
  "buy_signals",
  "position_opened",
  "position_closed",
  "operational_alerts",
  "lifecycle_events",
];

const SECONDARY_ORDER: NotificationCategory[] = [
  "no_buy_decisions",
  "capital_events",
];

export function BotNotificationsCard({ botId }: { botId: string }) {
  const [prefs, setPrefs] = useState<BotNotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPrefs(await notificationsApi.getBotPreferences(botId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load bot notification settings.");
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void load();
  }, [load]);

  const commit = async (patch: Parameters<typeof notificationsApi.updateBotPreferences>[1]) => {
    setSaving(true);
    setError(null);
    try {
      setPrefs(await notificationsApi.updateBotPreferences(botId, patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save bot notification settings.");
    } finally {
      setSaving(false);
    }
  };

  const setMode = (mode: "inherit" | "custom") => {
    if (!prefs) return;
    const inherit = mode === "inherit";
    setPrefs({ ...prefs, inherit_account_defaults: inherit });
    void commit({ inherit_account_defaults: inherit });
  };

  const toggleCat = (cat: NotificationCategory, channel: keyof NotificationChannelToggles, value: boolean) => {
    if (!prefs) return;
    setPrefs({
      ...prefs,
      inherit_account_defaults: false,
      categories: {
        ...prefs.categories,
        [cat]: { ...prefs.categories[cat], [channel]: value },
      },
    });
    void commit({
      inherit_account_defaults: false,
      categories: { [cat]: { [channel]: value } },
    });
  };

  const emailCap = prefs?.channels.email;
  const smsCap = prefs?.channels.sms;
  const emailDisabled = !emailCap?.available || Boolean(prefs?.effective_external_paused) || saving;
  const smsDisabled = !smsCap?.available || Boolean(prefs?.effective_external_paused) || saving;

  const renderRows = (keys: NotificationCategory[]) => {
    if (!prefs) return null;
    return keys.map((cat) => {
      const meta = prefs.category_meta[cat];
      const row = prefs.categories[cat] ?? { in_app: false, email: false, sms: false };
      if (!meta) return null;
      return (
        <tr key={cat} className="border-t border-white/[0.06]">
          <td className="py-2 pr-3 text-[12.5px] text-[#FAFAFA]">{meta.label}</td>
          <td className="px-2 py-2 text-center">
            <ToggleSwitch
              checked={Boolean(row.in_app)}
              disabled={saving}
              label={`${meta.label} in-app`}
              onChange={(v) => toggleCat(cat, "in_app", v)}
            />
          </td>
          <td className="px-2 py-2 text-center">
            <ToggleSwitch
              checked={Boolean(emailCap?.available && !prefs.effective_external_paused && row.email)}
              disabled={emailDisabled}
              label={`${meta.label} email`}
              onChange={(v) => toggleCat(cat, "email", v)}
            />
          </td>
          <td className="pl-2 py-2 text-center">
            <ToggleSwitch
              checked={Boolean(smsCap?.available && !prefs.effective_external_paused && row.sms)}
              disabled={smsDisabled}
              label={`${meta.label} SMS`}
              onChange={(v) => toggleCat(cat, "sms", v)}
            />
          </td>
        </tr>
      );
    });
  };

  return (
    <section id="bot-notifications" className={`${workspaceSurface} px-4 py-3.5 lg:col-span-2`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <h2 className="text-[13px] font-medium text-[#FAFAFA]">Notifications</h2>
          <WorkspaceInfo label="Per-bot notifications">
            Inherit account defaults or override categories for this bot only. Account-level external pause overrides
            custom bot settings.
          </WorkspaceInfo>
        </div>

        {prefs ? (
          <SegmentedControl
            value={prefs.inherit_account_defaults ? "inherit" : "custom"}
            ariaLabel="Bot notification mode"
            onChange={setMode}
            options={[
              ["inherit", "Account defaults"],
              ["custom", "Custom"],
            ]}
          />
        ) : null}
      </div>

      {loading && !prefs ? (
        <p className="mt-3 text-[12.5px] text-[#FAFAFA]/55">Loading…</p>
      ) : error && !prefs ? (
        <p className="mt-3 text-[12.5px] text-[#FCA5A5]">{error}</p>
      ) : prefs ? (
        prefs.inherit_account_defaults ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[#FAFAFA]/65">
            <span>Using account notification defaults.</span>
            <Link
              to="/account?tab=preferences#notifications"
              className="text-[12.5px] text-[#FAFAFA]/80 underline underline-offset-2 hover:text-[#FAFAFA]"
            >
              Account settings
            </Link>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5 text-[12.5px]">
              <span className="text-[#FAFAFA]/75">
                {prefs.account_external_paused
                  ? "External alerts paused at account level"
                  : "Pause external alerts for this bot"}
              </span>
              <ToggleSwitch
                checked={prefs.effective_external_paused}
                disabled={saving || prefs.account_external_paused}
                label="Pause external alerts for this bot"
                onChange={(v) => {
                  setPrefs({ ...prefs, external_paused: v, effective_external_paused: v || prefs.account_external_paused });
                  void commit({ inherit_account_defaults: false, external_paused: v });
                }}
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[18rem] border-collapse text-left">
                <thead>
                  <tr className="text-[11px] font-medium uppercase tracking-wider text-[#FAFAFA]/50">
                    <th className="pb-1.5 pr-3 font-medium">Event</th>
                    <th className="px-2 pb-1.5 text-center font-medium">In-app</th>
                    <th className="px-2 pb-1.5 text-center font-medium">Email</th>
                    <th className="pl-2 pb-1.5 text-center font-medium">SMS</th>
                  </tr>
                </thead>
                <tbody>{renderRows(PRIMARY_ORDER)}</tbody>
              </table>
            </div>

            <div>
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
                className="inline-flex min-h-8 items-center gap-1 text-[12px] text-[#FAFAFA]/65 hover:text-[#FAFAFA]"
              >
                {advancedOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                <span>Secondary events</span>
              </button>
              {advancedOpen ? (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[18rem] border-collapse text-left">
                    <tbody>{renderRows(SECONDARY_ORDER)}</tbody>
                  </table>
                </div>
              ) : null}
            </div>

            {error ? <p className="text-[12px] text-[#FCA5A5]">{error}</p> : null}
          </div>
        )
      ) : null}
    </section>
  );
}
