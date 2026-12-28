import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  notificationsApi,
  type AccountNotificationPreferences,
  type NotificationCategory,
  type NotificationChannelToggles,
} from "@/lib/api";
import { WorkspaceInfo } from "@/features/workspace/info";
import { cn } from "@/lib/utils";

const SECTION_GROUPS: {
  id: "research" | "paper_trading" | "operational_alerts" | "account";
  label: string;
  categories: NotificationCategory[];
}[] = [
  {
    id: "research",
    label: "Research",
    categories: ["research_completed", "research_failed"],
  },
  {
    id: "paper_trading",
    label: "Paper trading",
    categories: ["buy_signals", "position_opened", "position_closed", "lifecycle_events"],
  },
  {
    id: "operational_alerts",
    label: "Operational alerts",
    categories: ["operational_alerts"],
  },
  {
    id: "account",
    label: "Account",
    categories: ["account_credits", "account_notices"],
  },
];

const SECONDARY_PAPER_ORDER: NotificationCategory[] = [
  "no_buy_decisions",
  "capital_events",
  "portfolio_summaries",
];

export function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40",
        disabled
          ? "cursor-not-allowed border-white/[0.08] bg-white/[0.04] opacity-40"
          : checked
            ? "cursor-pointer border-[#A6ECC8]/60 bg-[#A6ECC8]/25"
            : "cursor-pointer border-white/20 bg-white/[0.06] hover:border-white/35",
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-3.5 w-3.5 rounded-full transition-transform",
          checked && !disabled ? "translate-x-[18px] bg-[#A6ECC8]" : "translate-x-[2px] bg-[#FAFAFA]/75",
        )}
      />
    </button>
  );
}

export function NotificationPreferencesCard() {
  const [prefs, setPrefs] = useState<AccountNotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await notificationsApi.getPreferences();
      setPrefs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load notification preferences.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const commit = async (patch: Parameters<typeof notificationsApi.updatePreferences>[0]) => {
    setSaving(true);
    setError(null);
    try {
      const next = await notificationsApi.updatePreferences(patch);
      setPrefs(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save notification preferences.");
    } finally {
      setSaving(false);
    }
  };

  const toggleCategory = (cat: NotificationCategory, channel: keyof NotificationChannelToggles, value: boolean) => {
    if (!prefs) return;
    const optimistic: AccountNotificationPreferences = {
      ...prefs,
      categories: {
        ...prefs.categories,
        [cat]: { ...prefs.categories[cat], [channel]: value },
      },
    };
    setPrefs(optimistic);
    void commit({ categories: { [cat]: { [channel]: value } } });
  };

  const toggleExternalPaused = (next: boolean) => {
    if (!prefs) return;
    setPrefs({ ...prefs, external_paused: next });
    void commit({ external_paused: next });
  };

  const toggleMonetary = (next: boolean) => {
    if (!prefs) return;
    setPrefs({ ...prefs, include_monetary_in_external: next });
    void commit({ include_monetary_in_external: next });
  };

  const emailCap = prefs?.channels.email;
  const emailToggleDisabled = !emailCap?.available || Boolean(prefs?.external_paused) || saving;

  const renderRows = (keys: NotificationCategory[]) => {
    if (!prefs) return null;
    return keys.map((cat) => {
      const meta = prefs.category_meta[cat];
      const row = prefs.categories[cat] ?? { in_app: false, email: false, sms: false };
      if (!meta) return null;
      const mandatoryInApp = Boolean(meta.mandatory_in_app);
      return (
        <tr key={cat} className="border-t border-white/[0.06]">
          <td className="py-2.5 pr-3">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] text-[#FAFAFA]">{meta.label}</span>
              {mandatoryInApp ? (
                <span className="rounded border border-white/15 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-[#FAFAFA]/65">
                  Required
                </span>
              ) : null}
              <WorkspaceInfo label={meta.label}>{meta.description}</WorkspaceInfo>
            </div>
          </td>
          <td className="px-2 py-2.5 text-center">
            <div className="inline-flex min-h-9 min-w-9 items-center justify-center">
              <ToggleSwitch
                checked={mandatoryInApp ? true : Boolean(row.in_app)}
                disabled={saving || mandatoryInApp}
                label={`${meta.label} in-app`}
                onChange={(v) => toggleCategory(cat, "in_app", v)}
              />
            </div>
          </td>
          <td className="pl-2 py-2.5 text-center">
            <div className="inline-flex min-h-9 min-w-9 items-center justify-center">
              <ToggleSwitch
                checked={Boolean(emailCap?.available && !prefs.external_paused && row.email)}
                disabled={emailToggleDisabled}
                label={`${meta.label} email`}
                onChange={(v) => toggleCategory(cat, "email", v)}
              />
            </div>
          </td>
        </tr>
      );
    });
  };

  return (
    <section id="notifications" className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium text-[#FAFAFA]">Notifications</h3>
          <WorkspaceInfo label="About notifications">
            Product alerts are separate from marketing emails and mandatory security notices. External email delivery is
            strictly opt-in, requires a verified account email, and obeys per-account quotas. Per-bot overrides are
            available in each bot&apos;s Configuration tab.
          </WorkspaceInfo>
        </div>

        {prefs ? (
          <div className="flex items-center gap-2.5">
            <span className="text-[12px] text-[#FAFAFA]/60">Pause external email</span>
            <ToggleSwitch
              checked={prefs.external_paused}
              disabled={saving}
              label="Pause all external notifications"
              onChange={toggleExternalPaused}
            />
          </div>
        ) : null}
      </div>

      {loading && !prefs ? (
        <p className="mt-4 text-[13px] text-[#FAFAFA]/55">Loading preferences…</p>
      ) : error && !prefs ? (
        <div className="mt-4 space-y-2">
          <p className="text-[13px] text-[#FCA5A5]">{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex min-h-9 items-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA] hover:bg-white/[0.05]"
          >
            Try again
          </button>
        </div>
      ) : prefs ? (
        <div className="mt-4 space-y-5">
          {SECTION_GROUPS.map((section) => (
            <div key={section.id} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h4 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#FAFAFA]/55">
                  {section.label}
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[18rem] border-collapse text-left">
                  <thead>
                    <tr className="text-[11px] font-medium uppercase tracking-wider text-[#FAFAFA]/45">
                      <th className="pb-1.5 pr-3 font-medium">Event</th>
                      <th className="w-20 px-2 pb-1.5 text-center font-medium">In-app</th>
                      <th className="w-24 pl-2 pb-1.5 text-center font-medium">
                        <span className="inline-flex items-center justify-center gap-1">
                          Email
                          {!emailCap?.available ? (
                            <WorkspaceInfo label="Email availability">
                              {emailCap?.reason || "Email delivery is not configured in this environment."}
                            </WorkspaceInfo>
                          ) : null}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>{renderRows(section.categories)}</tbody>
                </table>
              </div>
            </div>
          ))}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] pt-3 text-[11.5px] text-[#FAFAFA]/50">
            <span>
              Email:{" "}
              <span className="text-[#FAFAFA]/75">
                {emailCap?.live_delivery
                  ? `Active${emailCap.recipient_hint ? ` (${emailCap.recipient_hint})` : ""}`
                  : emailCap?.provider === "preview"
                    ? "Local preview only"
                    : "Not configured"}
              </span>
            </span>
            <span>Security &amp; account access notices remain enabled in-app.</span>
            {prefs.external_paused ? <span className="text-[#FCD34D]">External email paused</span> : null}
          </div>

          <div className="border-t border-white/[0.06] pt-3">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
              className="inline-flex min-h-9 items-center gap-1.5 text-[12.5px] font-medium text-[#FAFAFA]/75 transition hover:text-[#FAFAFA]"
            >
              {advancedOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-[#FAFAFA]/55" aria-hidden />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[#FAFAFA]/55" aria-hidden />
              )}
              <span>Additional paper-trading events &amp; privacy</span>
            </button>

            {advancedOpen ? (
              <div className="mt-3 space-y-4">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[18rem] border-collapse text-left">
                    <tbody>{renderRows(SECONDARY_PAPER_ORDER)}</tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12.5px] text-[#FAFAFA]/85">Include monetary values in external emails</span>
                    <WorkspaceInfo label="Monetary value privacy">
                      When disabled, external emails omit exact paper P&amp;L and virtual capital amounts. Full figures
                      remain available inside Convolve.
                    </WorkspaceInfo>
                  </div>
                  <ToggleSwitch
                    checked={prefs.include_monetary_in_external}
                    disabled={saving}
                    label="Include monetary values in external emails"
                    onChange={toggleMonetary}
                  />
                </div>
              </div>
            ) : null}
          </div>

          {error ? <p className="text-[12.5px] text-[#FCA5A5]">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
