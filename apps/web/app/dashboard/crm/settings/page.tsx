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
import { AGENTIVE_ENABLED } from "@/components/crm/CallDock";
import { Btn, CRM_CSS, CodeChip, HeaderBand, NoAccess, inputStyle, tdStyle, thStyle } from "@/components/crm/kit";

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
      {allowed && data && AGENTIVE_ENABLED && <DialerPanel stored={data.values.dialer} codes={data.values.codes ?? {}} onSaved={() => mutate()} />}
      {allowed && <UserColors />}
      {allowed && <AiPanel />}
    </div>
  );
}

type AiSettings = { enabled: boolean; start: string; end: string; morning: string; test_only: boolean; test_numbers: string[]; template: string;
  whatsapp: boolean; catch_up: boolean; catch_up_from: string; agent: string; calling_number: string; campaign: string | null; omnidim: string; wati: string;
  secrets: { tool: boolean; webhook: boolean } };
type AiSummary = { seen: number; pushed: number; called: number; calls: number; minutes: number; cost_usd: number; interested: number; follow_up: number;
  not_interested: number; unreachable: number; unclear: number; skipped: { reason: string; n: number }[]; whatsapp: { trigger: string; status: string; n: number }[] };
type Editable = Pick<AiSettings, "enabled" | "start" | "end" | "morning" | "test_only" | "template" | "whatsapp" | "catch_up" | "catch_up_from"> & { numbers: string };

/** On / off switch. */
function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      style={{ width: 44, height: 24, borderRadius: 12, border: 0, padding: 2, cursor: disabled ? "default" : "pointer", flex: "none",
        background: on ? R.good : "#d9cbb8", opacity: disabled ? 0.6 : 1, transition: "background .15s" }}>
      <span aria-hidden style={{ display: "block", width: 20, height: 20, borderRadius: 10, background: "#fff", boxShadow: "0 1px 3px rgba(0,0,0,.25)",
        transform: on ? "translateX(20px)" : "none", transition: "transform .15s" }} />
    </button>
  );
}

/** The AI calls (OmniDim; client, 1 Dec 2026): the Super Admin switches and sets them here (6 Dec 2026), and today's numbers. */
function AiPanel() {
  const { me } = useCrmMe();
  const owner = !!me?.is_owner;
  const { data: s, mutate } = useSWR<AiSettings>("/ai/settings", fetcher);
  const { data: t } = useSWR<AiSummary>("/ai/summary", fetcher, { refreshInterval: 60_000 });
  const { data: tpl } = useSWR<{ templates: { name: string }[] }>(owner ? "/crm/wati/templates" : null, fetcher);
  const [v, setV] = useState<Editable | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (s && !v) setV({ ...s, numbers: s.test_numbers.join(", ") }); }, [s, v]);
  useEffect(() => { if (!saved) return; const x = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(x); }, [saved]);
  if (!s || !v) return null;
  const set = (patch: Partial<Editable>) => setV({ ...v, ...patch });
  const save = async () => {
    setErr(""); setBusy(true);
    try {
      const { numbers, ...rest } = v;
      await api.put("/ai/settings", { ...rest, test_numbers: numbers.split(/[\s,]+/).filter(Boolean) });
      setSaved(true);
      const fresh = await mutate();
      if (fresh) setV({ ...fresh, numbers: fresh.test_numbers.join(", ") });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const row = (k: string, val: React.ReactNode, hint?: string) => (
    <tr><td style={{ ...tdStyle, color: R.mute, width: 230, verticalAlign: "top" }}>{k}{hint && <div style={{ fontSize: 11.5, marginTop: 2 }}>{hint}</div>}</td>
      <td style={{ ...tdStyle, fontWeight: 600 }}>{val}</td></tr>);
  const line = (...xs: React.ReactNode[]) => <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{xs}</div>;
  const time = (value: string, onChange: (x: string) => void, label: string) =>
    <input type="time" aria-label={label} value={value} disabled={!owner} onChange={(e) => onChange(e.target.value)} style={{ ...inputStyle, width: 130 }} />;
  const wa = (st: string) => (t?.whatsapp ?? []).filter((w) => w.status === st).reduce((n, w) => n + w.n, 0);
  const names = tpl?.templates.map((x) => x.name) ?? [];
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "12px 14px" }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>🤖 AI calls (OmniDim)</h2>
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: R.mute }}>
        New leads inside the calling hours are called by the AI; reps come first. {owner ? "Changes apply within a minute of saving." : "Only the Super Admin can change these."}</p>
      <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 760, fontSize: 13 }}><tbody>
        {row("Switched on", line(<Switch key="s" on={v.enabled} onChange={(x) => set({ enabled: x })} label="AI calling" disabled={!owner} />,
          <span key="t">{v.enabled ? "On: the AI calls new leads" : "Off: no lead is sent to OmniDim"}</span>))}
        {row("Calling hours (IST)", line(time(v.start, (x) => set({ start: x }), "Calling starts"), <span key="to">to</span>, time(v.end, (x) => set({ end: x }), "Calling ends")),
          "OmniDim's own campaign hours follow these")}
        {row("Call the waiting leads when calling opens", line(<Switch key="s" on={v.catch_up} onChange={(x) => set({ catch_up: x })} label="Call the waiting leads" disabled={!owner} />,
          v.catch_up ? <span key="t" style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>On: at {v.start}, the unassigned new leads since yesterday
            {time(v.catch_up_from, (x) => set({ catch_up_from: x }), "Waiting leads since yesterday at")} are called</span>
            : <span key="t">Off: leads outside the hours stay with the reps</span>),
          "Only leads with no rep assigned and no status saved")}
        {row("Call later / no answer go to reps at", line(time(v.morning, (x) => set({ morning: x }), "Back to the reps at"), <span key="t">next morning (Sunday skipped)</span>))}
        {row("Test numbers only", <div style={{ display: "grid", gap: 6 }}>
          {line(<Switch key="s" on={v.test_only} onChange={(x) => set({ test_only: x })} label="Test numbers only" disabled={!owner} />,
            <span key="t">{v.test_only ? "On: only these numbers are called" : "Off: every new lead"}</span>)}
          {v.test_only && <input aria-label="Test numbers" value={v.numbers} disabled={!owner} onChange={(e) => set({ numbers: e.target.value })}
            placeholder="10-digit mobiles, comma separated: 9876543210, 9123456789" style={{ ...inputStyle, maxWidth: 420, fontWeight: 400 }} />}
        </div>)}
        {row("WhatsApp template", owner
          ? <select aria-label="WhatsApp template" value={v.template} onChange={(e) => set({ template: e.target.value })} style={{ ...inputStyle, maxWidth: 420 }}>
              {!names.includes(v.template) && <option value={v.template}>{v.template}</option>}
              {names.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          : v.template, "The ₹299 link the AI sends; its first variable gets the customer's name")}
        {row("WhatsApp (WATI)", line(<Switch key="s" on={v.whatsapp} onChange={(x) => set({ whatsapp: x })} label="WhatsApp sending" disabled={!owner} />,
          <span key="t">{v.whatsapp ? `On · ${s.wati}` : "Off: no link is sent; the lead says to send it by hand"}</span>))}
        {row("OmniDim", `${s.omnidim} · agent ${s.agent} · ${s.calling_number} · campaign ${s.campaign ?? "not set"}`)}
        {row("Secrets for OmniDim", s.secrets.tool && s.secrets.webhook ? "set" : "NOT set: OmniDim's calls to CallFlow are refused")}
        {t && row("Today", `${t.pushed} sent to OmniDim · ${t.called} called (${t.minutes} min, ~$${t.cost_usd}) · ${t.interested} interested · ${t.follow_up} call later · ${t.not_interested} not interested · ${t.unreachable} no answer · WhatsApp ${wa("sent") + wa("mock")} sent, ${wa("failed")} failed`)}
      </tbody></table>
      {owner && <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10 }}>
        <Btn onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Btn>
        {saved && <span role="status" style={{ color: R.good, fontSize: 13, fontWeight: 600 }}>Saved ✓</span>}
        {err && <span role="alert" style={{ color: R.bad, fontSize: 13 }}>{err}</span>}
      </div>}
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

// The Agentive progressive dialer (client, 22 Dec 2026). Same defaults as DEFAULT_DIALER in the API (lib/agentive.ts).
type DialerCfg = { enabled: boolean; auto_advance: boolean; countdown_sec: number; start: string; end: string; max_per_hour: number | null; max_per_day: number | null;
  min_gap_min: number; pool: "shared" | "mine"; serve_codes: string[] | null; order: DialOrder[] };
type DialOrder = "callback" | "retry" | "new" | "other";
const ALL_GROUPS: DialOrder[] = ["callback", "new", "retry", "other"];
const DIALER_DEFAULT: DialerCfg = { enabled: false, auto_advance: false, countdown_sec: 10, start: "09:00", end: "21:00", max_per_hour: null, max_per_day: null,
  min_gap_min: 30, pool: "shared", serve_codes: null, order: ALL_GROUPS };

/** A number box that keeps what you type (clearing it and typing 10 gives 10, not 010); a wrong or empty entry goes back to the last good value when you leave the box. */
function NumInput({ value, onChange, label, min, max, blank = false }: { value: number | null; onChange: (n: number | null) => void; label: string; min: number; max: number; blank?: boolean }) {
  const show = (v: number | null) => (v === null ? "" : String(v));
  const [text, setText] = useState(show(value));
  useEffect(() => setText(show(value)), [value]);
  return (
    <input type="number" inputMode="numeric" aria-label={label} min={min} max={max} value={text} placeholder={blank ? "No limit" : undefined}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        if (t === "" && blank) return onChange(null);
        const n = Number(t);
        if (t !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(Math.floor(n));
      }}
      onBlur={() => setText(show(value))} style={{ ...inputStyle, width: 90 }} />
  );
}

function DialerPanel({ stored, codes, onSaved }: { stored?: Partial<DialerCfg>; codes: Record<string, { label: string; role?: string }>; onSaved: () => void }) {
  // an older saved order has three groups: the fourth goes last
  const [v, setV] = useState<DialerCfg>(() => { const m = { ...DIALER_DEFAULT, ...stored }; return { ...m, order: [...m.order, ...ALL_GROUPS.filter((g) => !m.order.includes(g))] }; });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const set = (p: Partial<DialerCfg>) => setV({ ...v, ...p });
  const save = async () => {
    setMsg(""); setBusy(true);
    try { await api.patch("/crm/settings/values/dialer", v); setMsg("Saved"); onSaved(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const row = (k: string, val: React.ReactNode, hint?: string) => (
    <tr><td style={{ ...tdStyle, color: R.mute, width: 230, verticalAlign: "top" }}>{k}{hint && <div style={{ fontSize: 11.5, marginTop: 2 }}>{hint}</div>}</td>
      <td style={{ ...tdStyle, fontWeight: 600 }}>{val}</td></tr>);
  const line = (...xs: React.ReactNode[]) => <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{xs}</div>;
  const num = (value: number | null, onChange: (n: number | null) => void, label: string, min: number, max: number, blank = false) =>
    <NumInput value={value} onChange={onChange} label={label} min={min} max={max} blank={blank} />;
  // Every status code can be ticked. A new lead has no code in the database (the Leads page shows it as Z), so Z means "new".
  // Closed and joined codes close a lead for good: they are called only when ticked here, and start unticked.
  const kindOf = (c: string): DialOrder => c === "Z" ? "new" : codes[c]?.role === "retry" ? "retry" : codes[c]?.role === "callback" || codes[c]?.role === "other" ? "callback" : "other";
  const letters = Object.keys(codes).sort();
  const picked = new Set(v.serve_codes ?? letters.filter((c) => kindOf(c) !== "other"));
  const toggle = (c: string, on: boolean) => { const n = new Set(picked); if (on) n.add(c); else n.delete(c); set({ serve_codes: letters.filter((x) => n.has(x)) }); };
  const GROUP: Record<DialOrder, string> = { callback: "Callbacks due or overdue", retry: "Retries whose wait is over", new: "New leads (never called)", other: "Closed or joined leads (ticked ones only)" };
  const lettersOf = (g: DialOrder) => letters.filter((c) => kindOf(c) === g).join(", ");
  const move = (i: number, d: -1 | 1) => { const o = [...v.order]; const k = i + d; if (k < 0 || k >= o.length) return; [o[i], o[k]] = [o[k], o[i]]; set({ order: o }); };
  return (
    <section style={{ background: R.card, border: `1px solid ${R.line}`, borderRadius: 14, padding: "12px 14px" }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>📞 Agentive dialer</h2>
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: R.mute }}>
        A rep starts a session on the Leads page and CallFlow serves the next lead, skipping any lead another rep is on. Changes apply at once.</p>
      <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 760, fontSize: 13 }}><tbody>
        {row("Switched on", line(<Switch key="s" on={v.enabled} onChange={(x) => set({ enabled: x })} label="Dialer" />,
          <span key="t">{v.enabled ? "On: reps see the dialer on the Leads page" : "Off: no dialer bar"}</span>))}
        {row("Auto-advance", line(<Switch key="s" on={v.auto_advance} onChange={(x) => set({ auto_advance: x })} label="Auto-advance" />,
          <span key="t">{v.auto_advance ? "On: when a call ends, the next lead is called after a countdown" : "Off: the rep presses Next lead each time"}</span>),
          "The rep can always Call now, Skip or Pause (to fill the form) during the countdown")}
        {row("Countdown", line(num(v.countdown_sec, (n) => set({ countdown_sec: n ?? 10 }), "Countdown seconds", 3, 30), <span key="t">seconds before an auto-advance call</span>))}
        {row("Dialer hours (IST)", line(
          <input key="a" type="time" aria-label="Dialer starts" value={v.start} onChange={(e) => set({ start: e.target.value })} style={{ ...inputStyle, width: 130 }} />, <span key="to">to</span>,
          <input key="b" type="time" aria-label="Dialer ends" value={v.end} onChange={(e) => set({ end: e.target.value })} style={{ ...inputStyle, width: 130 }} />),
          "Outside these hours no lead is served")}
        {row("Calls per rep", line(num(v.max_per_hour, (n) => set({ max_per_hour: n }), "Calls per hour", 1, 1000, true), <span key="h">an hour,</span>,
          num(v.max_per_day, (n) => set({ max_per_day: n }), "Calls per day", 1, 5000, true), <span key="d">a day</span>),
          "Our own cap per rep. Leave empty for none: the half-yearly plan has no daily allowance")}
        {row("Statuses called", <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(215px, 1fr))", gap: "8px 18px" }}>{letters.map((c) => {
            const k = kindOf(c);
            return <label key={c} style={{ display: "grid", gridTemplateColumns: "18px 34px minmax(0,1fr)", alignItems: "center", gap: 8, opacity: picked.has(c) ? 1 : 0.65 }}>
              <input type="checkbox" checked={picked.has(c)} onChange={(e) => toggle(c, e.target.checked)} />
              <CodeChip code={c} />
              <span style={{ minWidth: 0, lineHeight: 1.2 }}>{codes[c].label}
                <span style={{ display: "block", fontWeight: 400, color: R.mute, fontSize: 11.5 }}>{k === "new" ? "new leads" : k === "retry" ? "retry" : k === "callback" ? "callback" : "closed or joined"}</span></span></label>;
          })}</div>
          <div style={{ fontWeight: 400, fontSize: 12, color: R.mute }}>Ticked = called. <b>Unticked = never called</b> (by the dialer; the 📞 button on a closed lead also needs its status ticked). Statuses that close or convert a lead start unticked; tick one only if those leads should be called again.</div>
        </div>, "A new lead counts as Z. Retry and callback leads are called once their time has come")}
        {row("Order of calling", <div style={{ display: "grid", gap: 6 }}>{v.order.map((g, i) =>
          <div key={g} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ width: 22, color: R.mute }}>{i + 1}.</span>
            <span style={{ minWidth: 250 }}>{GROUP[g]} <span style={{ fontWeight: 400, color: R.mute, fontSize: 12 }}>({lettersOf(g) || "none"})</span></span>
            <Btn kind="ghost" onClick={() => move(i, -1)} disabled={i === 0} title="Call earlier" style={{ padding: "3px 9px" }}>▲</Btn>
            <Btn kind="ghost" onClick={() => move(i, 1)} disabled={i === v.order.length - 1} title="Call later" style={{ padding: "3px 9px" }}>▼</Btn>
          </div>)}</div>, "The dialer finishes the first group before the next. Inside a group: oldest due first; new leads newest first")}
        {row("Same number again after", line(num(v.min_gap_min, (n) => set({ min_gap_min: n ?? 30 }), "Minutes between calls to one number", 0, 1440), <span key="t">minutes</span>))}
        {row("Which leads", <select aria-label="Lead pool" value={v.pool} onChange={(e) => set({ pool: e.target.value as DialerCfg["pool"] })} style={{ ...inputStyle, maxWidth: 420 }}>
          <option value="shared">Unassigned leads and the rep&apos;s own</option>
          <option value="mine">Only the rep&apos;s own leads</option></select>)}
      </tbody></table>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10 }}>
        <Btn onClick={save} disabled={busy}>{busy ? "Saving…" : "Save dialer settings"}</Btn>
        {msg && <span role="status" style={{ fontSize: 13, color: msg === "Saved" ? R.good : R.bad }}>{msg}</span>}
      </div>
    </section>
  );
}
