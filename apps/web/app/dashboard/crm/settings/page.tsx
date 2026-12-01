"use client";

// Codes (was "CRM & Pay Settings"): the lead status codes (A, B, C…) and the payment status codes (1, 2, 3…) — name
// each one and pick its colour (client, 12 and 14 Nov 2026).
// What a code does and the follow-up rules are no longer shown here; each code keeps the behaviour it has.
// Who may open the CRM tabs is ticked on the Users tab.
import { useEffect, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { R } from "@/components/report/kit";
import { api, fetcher } from "@/lib/api";
import { CODE_LETTERS, codeList, type Code, type CodeMeta, type CodeSetting, type CrmConfig } from "@/lib/crm";
import { useCrmMe } from "@/hooks/useCrmMe";
import ColorPalette, { ColorChip } from "@/components/crm/ColorPalette";
import { Btn, CRM_CSS, HeaderBand, NoAccess, inputStyle, tdStyle, thStyle } from "@/components/crm/kit";

type Settings = { values: Record<string, any> };

export default function CrmSettingsPage() {
  const { me, can } = useCrmMe();
  const allowed = !!me && can("crm_settings");
  const { data, error, mutate } = useSWR<Settings>(allowed ? "/crm/settings" : null, fetcher);
  if (me && !allowed) return <NoAccess what="Codes" />;

  return (
    <div style={{ padding: "8px 4px 40px", color: R.ink, display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 14 }}>
      <style>{CRM_CSS}</style>
      <HeaderBand eyebrow="CRM" title="Codes" sub="Lead and payment status codes, and their colours" />
      {error ? <p role="alert" style={{ color: R.bad }}>{(error as Error).message}</p> : !data || !me ? <p style={{ color: R.mute }}>Loading…</p>
        // side by side when there is room (client, 14 Nov), one under the other on a narrow screen
        : <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "flex-start" }}>
          <Statuses codes={data.values.codes} onSaved={() => mutate()} />
          <PayStatuses codes={data.values.pay_codes ?? {}} onSaved={() => mutate()} />
        </div>}
      {allowed && <UserColors />}
      {allowed && <AiPanel />}
    </div>
  );
}

type AiSettings = { enabled: boolean; window: string; morning: string; test_numbers: number; template: string; agent: string; calling_number: string;
  campaign: string | null; omnidim: string; wati: string; secrets: { tool: boolean; webhook: boolean } };
type AiSummary = { seen: number; pushed: number; called: number; calls: number; minutes: number; cost_usd: number; interested: number; follow_up: number;
  not_interested: number; unreachable: number; unclear: number; skipped: { reason: string; n: number }[]; whatsapp: { trigger: string; status: string; n: number }[] };

/** After-5pm AI calls (client, 1 Dec 2026): the settings as they are on the server (changed there, not here) and today's numbers. */
function AiPanel() {
  const { data: s } = useSWR<AiSettings>("/ai/settings", fetcher);
  const { data: t } = useSWR<AiSummary>("/ai/summary", fetcher, { refreshInterval: 60_000 });
  if (!s) return null;
  const row = (k: string, v: React.ReactNode) => (
    <tr><td style={{ ...tdStyle, color: R.mute, width: 220 }}>{k}</td><td style={{ ...tdStyle, fontWeight: 600 }}>{v}</td></tr>);
  const wa = (st: string) => (t?.whatsapp ?? []).filter((w) => w.status === st).reduce((n, w) => n + w.n, 0);
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "12px 14px" }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>🤖 After-5pm AI calls (OmniDim)</h2>
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: R.mute }}>Read only: these are set on the server. New leads in the window are called by the AI; reps come first.</p>
      <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 720, fontSize: 13 }}><tbody>
        {row("Switched on", s.enabled ? "Yes" : "No: no lead is sent to OmniDim")}
        {row("Calling window (IST)", s.window)}
        {row("Call later / no answer go to reps at", `${s.morning} next morning (Sunday skipped)`)}
        {row("Test numbers only", s.test_numbers ? `Yes, ${s.test_numbers} number${s.test_numbers === 1 ? "" : "s"}` : "No: every lead")}
        {row("WhatsApp template", s.template)}
        {row("OmniDim", `${s.omnidim} · agent ${s.agent} · ${s.calling_number} · campaign ${s.campaign ?? "not set"}`)}
        {row("WATI", s.wati)}
        {row("Secrets for OmniDim", s.secrets.tool && s.secrets.webhook ? "set" : "NOT set: OmniDim's calls to CallFlow are refused")}
        {t && row("Today", `${t.pushed} sent to OmniDim · ${t.called} called (${t.minutes} min, ~$${t.cost_usd}) · ${t.interested} interested · ${t.follow_up} call later · ${t.not_interested} not interested · ${t.unreachable} no answer · WhatsApp ${wa("sent") + wa("mock")} sent, ${wa("failed")} failed`)}
      </tbody></table>
    </section>
  );
}

/** The sheet's codes: the owner names each one, picks its colour, and can add new ones. */
function Statuses({ codes, onSaved }: { codes: Record<Code, CodeSetting>; onSaved: () => void }) {
  const [v, setV] = useState(() => codeList(codes));
  const free = CODE_LETTERS.filter((c) => !v.some((x) => x.code === c));
  // shortcut: a new code is saved as "other" (no automatic follow-up, the rep may set one), since
  // "what it does" is no longer asked; bring the choice back if new codes need other behaviour.
  const add = () => free[0] && setV([...v, { code: free[0], label: "", role: "other", kind: "other", rule: "" }]);
  const isNew = (c: string) => !codes?.[c];
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(t); }, [saved]);
  const set = (i: number, patch: Partial<CodeMeta>) => setV(v.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const save = async () => {
    setErr("");
    try {
      // each code keeps the behaviour it already has; only its name and colour change here
      const body = Object.fromEntries(v.map(({ code, kind, rule, ...c }) => {
        const label = c.label.trim() || `Code ${code}`;
        return [code, { ...c, label, color: c.color || undefined, ...(c.role === "other" ? { description: c.description?.trim() || label } : {}) }];
      }));
      await api.patch("/crm/settings/values/codes", body);
      setSaved(true);
      onSaved();
      globalMutate("/crm/config");
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "16px 18px", flex: "1 1 460px", minWidth: 0 }}>
      <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>Statuses</h3>
      <p style={{ margin: "2px 0 12px", fontSize: 12, color: R.mute }}>
        The codes from the lead sheet. Name each one and pick its colour with the palette button: the code is shown in that colour on the Leads tab. Add a new one with + Add status.</p>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 13.5 }}>
          <thead><tr><th style={thStyle}>Code</th><th style={thStyle}>Name</th><th style={{ ...thStyle, textAlign: "center" }}>Colour</th></tr></thead>
          <tbody>
            {v.map((c, i) => (
              <tr key={c.code}>
                <td style={{ ...tdStyle, fontWeight: 800, fontSize: 15 }}>
                  {isNew(c.code)
                    ? <select aria-label="Letter of the new status" value={c.code} onChange={(e) => set(i, { code: e.target.value })} style={{ ...inputStyle, width: 64, fontWeight: 800 }}>
                        {[c.code, ...free].sort().map((l) => <option key={l} value={l}>{l}</option>)}
                      </select>
                    : <ColorChip color={c.color}>{c.code}</ColorChip>}
                </td>
                <td style={tdStyle}><input aria-label={`Name of code ${c.code}`} value={c.label} maxLength={40} onChange={(e) => set(i, { label: e.target.value })} style={{ ...inputStyle, width: 220 }} /></td>
                <td style={{ ...tdStyle, textAlign: "center" }}>
                  <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
                    <ColorPalette code={c.code} value={c.color} onSelect={(color) => set(i, { color })} />
                    {isNew(c.code) && <button type="button" aria-label={`Remove new status ${c.code}`} onClick={() => setV(v.filter((_, j) => j !== i))}
                      style={{ border: 0, background: "none", color: R.mute, cursor: "pointer", fontSize: 16 }}>×</button>}
                  </span>
                </td>
              </tr>
            ))}
            {free.length > 0 && <tr><td style={tdStyle} colSpan={3}><Btn kind="ghost" onClick={add}>+ Add status</Btn></td></tr>}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12 }}>
        <Btn onClick={save}>Save</Btn>
        {saved && <span role="status" style={{ color: R.good, fontSize: 13, fontWeight: 600 }}>Saved ✓</span>}
        {err && <span role="alert" style={{ color: R.bad, fontSize: 13 }}>{err}</span>}
      </div>
    </section>
  );
}

type PayCode = { code: string; label: string; color?: string };

/** The Payments tab's status codes 1, 2, 3…: laid out like the lead statuses above. Code 1 is every payment's start. */
function PayStatuses({ codes, onSaved }: { codes: Record<string, { label: string; color?: string }>; onSaved: () => void }) {
  const [v, setV] = useState<PayCode[]>(() =>
    Object.entries({ "1": { label: "Code 1" }, ...codes }).map(([code, c]) => ({ code, ...c })).sort((a, b) => Number(a.code) - Number(b.code)));
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(t); }, [saved]);
  const set = (i: number, patch: Partial<PayCode>) => setV(v.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const isNew = (c: string) => c !== "1" && !codes[c];
  const next = String(Math.max(0, ...v.map((c) => Number(c.code))) + 1);
  const save = async () => {
    setErr("");
    try {
      await api.patch("/crm/settings/values/pay_codes", Object.fromEntries(v.map((c) => [c.code, { label: c.label.trim() || `Code ${c.code}`, color: c.color || undefined }])));
      setSaved(true);
      onSaved();
      globalMutate((k) => typeof k === "string" && k.startsWith("/payments"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "16px 18px", flex: "1 1 460px", minWidth: 0 }}>
      <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>Payment statuses</h3>
      <p style={{ margin: "2px 0 12px", fontSize: 12, color: R.mute }}>
        The codes on the Payments tab. Name each one and pick its colour with the palette button. Every payment starts on 1. Add a new one with + Add status.</p>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 13.5 }}>
          <thead><tr><th style={thStyle}>Code</th><th style={thStyle}>Name</th><th style={{ ...thStyle, textAlign: "center" }}>Colour</th></tr></thead>
          <tbody>
            {v.map((c, i) => (
              <tr key={c.code}>
                <td style={tdStyle}><ColorChip color={c.color}>{c.code}</ColorChip></td>
                <td style={tdStyle}><input aria-label={`Name of payment status ${c.code}`} value={c.label} maxLength={40} onChange={(e) => set(i, { label: e.target.value })} style={{ ...inputStyle, width: 220 }} /></td>
                <td style={{ ...tdStyle, textAlign: "center" }}>
                  <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
                    <ColorPalette code={c.code} value={c.color} onSelect={(color) => set(i, { color })} />
                    {isNew(c.code) && <button type="button" aria-label={`Remove new payment status ${c.code}`} onClick={() => setV(v.filter((_, j) => j !== i))}
                      style={{ border: 0, background: "none", color: R.mute, cursor: "pointer", fontSize: 16 }}>×</button>}
                  </span>
                </td>
              </tr>
            ))}
            {Number(next) <= 99 && <tr><td style={tdStyle} colSpan={3}><Btn kind="ghost" onClick={() => setV([...v, { code: next, label: "" }])}>+ Add status</Btn></td></tr>}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12 }}>
        <Btn onClick={save}>Save</Btn>
        {saved && <span role="status" style={{ color: R.good, fontSize: 13, fontWeight: 600 }}>Saved ✓</span>}
        {err && <span role="alert" style={{ color: R.bad, fontSize: 13 }}>{err}</span>}
      </div>
    </section>
  );
}

/** A colour per user (client, 20 Nov 2026): their name shows in it on the Recordings and Leads tabs. Below the code cards. */
function UserColors() {
  const { data: cfg, mutate } = useSWR<CrmConfig>("/crm/config", fetcher);
  const [v, setV] = useState<Record<string, string | null>>({});   // only the users changed here
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(t); }, [saved]);
  if (!cfg) return null;
  const save = async () => {
    setErr("");
    try {
      await api.patch("/crm/user-colors", v);
      setV({});
      setSaved(true);
      await mutate();
      // names on the Recordings tab pick the colour up on their next load
      globalMutate((k) => typeof k === "string" && k.startsWith("/calls"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "16px 18px", minWidth: 0 }}>
      <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>User colours</h3>
      <p style={{ margin: "2px 0 12px", fontSize: 12, color: R.mute }}>
        Pick a colour for each user with the palette button: their name is shown in that colour on the Recordings and Leads tabs.</p>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 13.5 }}>
          <thead><tr><th style={thStyle}>User</th><th style={{ ...thStyle, textAlign: "center" }}>Colour</th></tr></thead>
          <tbody>
            {cfg.reps.map((r) => {
              const color = r.id in v ? v[r.id] : r.color ?? null;
              return (
                <tr key={r.id}>
                  <td style={{ ...tdStyle, fontWeight: 700, color: color ?? R.ink, minWidth: 180 }}>{r.name}</td>
                  <td style={{ ...tdStyle, textAlign: "center" }}><ColorPalette code={r.name} value={color ?? undefined} onSelect={(c) => setV({ ...v, [r.id]: c ?? null })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12 }}>
        <Btn onClick={save} disabled={!Object.keys(v).length}>Save</Btn>
        {saved && <span role="status" style={{ color: R.good, fontSize: 13, fontWeight: 600 }}>Saved ✓</span>}
        {err && <span role="alert" style={{ color: R.bad, fontSize: 13 }}>{err}</span>}
      </div>
    </section>
  );
}
