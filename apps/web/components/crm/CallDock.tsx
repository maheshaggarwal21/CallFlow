"use client";

// Calls from the CRM through Agentive (client, 22 Dec 2026). Lives in the dashboard frame (Shell), so it survives page changes:
// - the rep's Agentive panel, embedded and hidden, carries the audio (needs the "CallFlow – Agentive panel embed" Chrome extension,
//   which lets the panel load inside CallFlow and answers our own calls at once);
// - the call box: who is being called, the live state, Mute / Hold / Hang up, then "Update status" (opens the lead form; the box goes away when that lead's status is saved).
// A lead row's 📞 button calls callLead(); the server places the call and keeps the lead locked to this rep while it lasts.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { R } from "@/components/report/kit";
import { groupPhone } from "@/lib/crm";
import { Icon } from "./icons";
import { callActions, setCallSnap, useCallPart, type PanelStatus } from "@/lib/callStore";

export const AGENTIVE_ENABLED = process.env.NEXT_PUBLIC_AGENTIVE_ENABLED === "true";
const PANEL = "https://voice.agentive.co.in";
type Lead = { id: string; name: string | null; phone10: string };
type Call = { id: string; lead_id: string; state: string; outcome: string | null; duration_sec: number | null; created_at: string };

/** Start a call to this lead (from any page). */
export const callLead = (lead: Lead) => window.dispatchEvent(new CustomEvent("cf-call", { detail: lead }));

const STATE_TEXT: Record<string, string> = {
  starting: "Contacting Agentive…", member_ringing: "Connecting your line…", member_answered: "Calling…",
  customer_ringing: "Ringing…", in_progress: "On call", held: "On hold", hanging_up: "Call ended",
};
const OUTCOME_TEXT: Record<string, string> = {
  completed: "Call completed", customer_no_answer: "Lead didn't answer", customer_busy: "Lead's line was busy",
  customer_rejected: "Lead rejected the call", customer_unreachable: "Lead's phone is unreachable", invalid_number: "Invalid number",
  member_no_answer: "Your panel didn't answer", member_declined: "You declined the call", canceled: "Call cancelled",
  transferred: "Call transferred", failed: "Call failed",
};
// the lead's voice volume, 25 %–400 % (the extension applies it with a limiter); remembered per laptop
const savedVolume = () => { try { const v = Number(localStorage.getItem("cf-call-volume")); return v >= 0.25 && v <= 4 ? v : 2.5; } catch { return 2.5; } };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export default function CallDock() {
  const frame = useRef<HTMLIFrameElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const [showPanel, setShowPanel] = useState(false);
  const [lead, setLead] = useState<Lead | null>(null);
  const [call, setCall] = useState<Call | null>(null);
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const talkStart = useRef<number | null>(null);
  const [extension, setExtension] = useState(false);
  const [panel, setPanel] = useState<PanelStatus>("unknown");   // from the extension (0.7.0+): signed in and Ready?
  const panelEndedAt = useRef(0);                                // the panel itself showed the call over (instant); the server confirms ~5 s later
  const barLead = useCallPart((x) => x.barLead);
  const hungUp = useRef(false);
  const [volume, setVolume] = useState(2.5);
  useEffect(() => setVolume(savedVolume()), []);
  const changeVolume = (v: number) => {
    setVolume(v);
    try { localStorage.setItem("cf-call-volume", String(v)); } catch { /* private window */ }
    tellPanel({ kind: "volume", gain: v });
  };

  const tellPanel = (msg: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ source: "callflow", ...msg }, PANEL);

  // Agentive keeps the rep's line for ~5 s after a call ends (member_on_call). A Call pressed in that gap waits here, then goes out by itself.
  const [queued, setQueued] = useState<Lead | null>(null);
  const openForm = useCallback((id: string) => {
    if (pathname === "/dashboard/crm") window.dispatchEvent(new CustomEvent("cf-open-lead", { detail: id })); else router.push(`/dashboard/crm?lead=${id}`);
  }, [pathname, router]);

  const starting = useRef(false);
  const start = useCallback(async (l: Lead) => {
    if (call?.state === "hanging_up") { setQueued(l); openForm(l.id); return; }
    // a second click while a call starts or runs must not touch that call (double-clicks on 📞)
    if (starting.current || (call && call.state !== "ended" && call.state !== "failed_to_start")) return;
    starting.current = true;
    setLead(l); setCall(null); setError(""); setMuted(false); talkStart.current = null; hungUp.current = false;
    tellPanel({ kind: "expect-call", seconds: 90, gain: savedVolume() }); // the extension answers our call in the panel at once
    panelEndedAt.current = 0;
    setCallSnap({ startedAt: Date.now() });
    // the lead form opens in front as the call starts, like pressing Call on the row (client, 22 Dec 2026)
    openForm(l.id);
    try {
      const r = await api.post<{ call_id: string; state: string }>("/crm/calls", { lead_id: l.id });
      setCall({ id: r.call_id, lead_id: l.id, state: r.state, outcome: null, duration_sec: null, created_at: new Date().toISOString() });
    } catch (e) {
      setError((e as Error).message);
      tellPanel({ kind: "expect-none" });
    } finally {
      starting.current = false;
    }
  }, [call, openForm]);
  useEffect(() => {
    if (!queued || call?.state === "hanging_up") return;
    setQueued(null);
    if (!call || call.state === "ended") start(queued);   // otherwise the call turned out to be still on: never dial over it
  }, [queued, call, start]);

  useEffect(() => {
    const on = (e: Event) => start((e as CustomEvent<Lead>).detail);
    window.addEventListener("cf-call", on);
    return () => window.removeEventListener("cf-call", on);
  }, [start]);

  // the panel reports mute changes (and its ring) through the extension
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== PANEL || e.data?.source !== "agentive-panel") return;
      setExtension(true);
      if (e.data.kind !== "muted" && e.data.kind !== "status") console.info("[callflow] Agentive panel:", e.data.kind, e.data.title ?? "");
      if (e.data.kind === "muted") setMuted(!!e.data.value);
      if (e.data.kind === "status") setPanel(e.data.status as PanelStatus);
      if (e.data.kind === "call-ended") {
        panelEndedAt.current = Date.now();
        setCall((c) => c && ["member_answered", "customer_ringing", "in_progress", "held"].includes(c.state) ? { ...c, state: "hanging_up" } : c);
      }
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);

  // poll our server while the call is live (it reads Agentive when no webhook came)
  const live = !!call && call.state !== "ended" && call.state !== "failed_to_start";
  const closing = call?.state === "hanging_up";
  useEffect(() => {
    if (!live || !call) return;
    const t = setInterval(async () => {
      try {
        const c = await api.get<Call>(`/crm/calls/${call.id}`);
        if (c.state === "in_progress" && talkStart.current === null) talkStart.current = Date.now();
        if (c.state === "ended") tellPanel({ kind: "expect-none" });
        // Agentive confirms a hang-up ~5 s later: keep showing "Call ended" until it does
        // (the panel's own end is believed for 8 s; if the server still says the call is live after that, it was a false alarm)
        const panelOver = Date.now() - panelEndedAt.current < 8000;
        setCall((hungUp.current || panelOver) && c.state !== "ended" ? { ...c, state: "hanging_up" } : c);
      } catch { /* next tick */ }
      setNow(Date.now());
    }, closing ? 1000 : 2000);   // the rep is waiting for the line: look more often
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); clearInterval(tick); };
  }, [live, closing, call?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the lead form was saved for this lead: the finished-call box has done its job. Closed without saving, it stays (with its cross).
  const shown = useRef<{ id: string | null; ended: boolean }>({ id: null, ended: false });
  shown.current = { id: lead?.id ?? null, ended: call?.state === "ended" };
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string | null>).detail;
      if (shown.current.ended && id && id === shown.current.id) { setLead(null); setCall(null); setError(""); }
    };
    window.addEventListener("cf-outcome-saved", on);
    return () => window.removeEventListener("cf-outcome-saved", on);
  }, []);

  // the dialer's trigger (client, 22 Dec 2026): a call the rep talked on ended (hung up or finished); not a ring the rep never answered
  const endedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!call || endedFor.current === call.id) return;
    const over = call.state === "ended" ? !["member_no_answer", "member_declined", "canceled", "failed"].includes(call.outcome ?? "")
      : call.state === "hanging_up" && talkStart.current !== null;
    if (!over) return;
    endedFor.current = call.id;
    window.dispatchEvent(new CustomEvent("cf-call-ended", { detail: call.lead_id }));
    window.dispatchEvent(new Event("cf-agentive-refresh"));
  }, [call]);

  const act = async (action: "hangup" | "hold" | "unhold") => {
    if (!call) return;
    setBusy(true);
    if (action === "hangup") { hungUp.current = true; setCall({ ...call, state: "hanging_up" }); tellPanel({ kind: "expect-none" }); }
    try { await api.post(`/crm/calls/${call.id}/${action}`, {}); if (action !== "hangup") setCall({ ...call, state: action === "hold" ? "held" : "in_progress" }); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  // no answer from the panel for 8 s: the extension is missing (or older than 0.7.0 when it only sends the older messages)
  useEffect(() => {
    if (panel !== "unknown") return;
    const t = setTimeout(() => setPanel((p) => (p === "unknown" ? (extension ? "old-extension" : "no-extension") : p)), 8000);
    return () => clearTimeout(t);
  }, [panel, extension]);

  const ended = call?.state === "ended";
  const talked = talkStart.current !== null ? Math.max(0, Math.round((now - talkStart.current) / 1000)) : 0;
  const status = error ? error
    : !call ? "Contacting Agentive…"
    : ended ? `${OUTCOME_TEXT[call.outcome ?? ""] ?? "Call ended"}${call.duration_sec ? ` · ${mmss(call.duration_sec)}` : ""}`
    : call.state === "in_progress" ? `On call · ${mmss(talked)}` : STATE_TEXT[call.state] ?? "Connecting…";

  // what the sidebar light and the lead form's call bar read (lib/callStore.ts)
  callActions.start = start; callActions.hangup = () => act("hangup"); callActions.hold = () => act(call?.state === "held" ? "unhold" : "hold");
  callActions.answer = () => tellPanel({ kind: "answer" }); callActions.mute = () => tellPanel({ kind: "mute" }); callActions.volume = changeVolume;
  callActions.tell = tellPanel; callActions.togglePanel = () => setShowPanel((v) => !v); callActions.close = () => { setLead(null); setCall(null); setError(""); };
  callActions.unqueue = () => setQueued(null);
  useEffect(() => {
    setCallSnap({ queued, panel, lead, call, live, ended, error, text: status, muted, busy, volume });
  }, [queued, panel, lead, call, live, ended, error, status, muted, busy, volume]);

  if (!AGENTIVE_ENABLED) return null;
  const showBox = !!lead && barLead !== lead.id;

  return (
    <>
      {/* the rep's Agentive panel: hidden, but loaded all day so it stays signed in and can ring */}
      {/* shown: fits between CallFlow's top bar (52 px) and the call box / Hide button, so its top (where Agentive asks
          for the microphone) is never off-screen */}
      <div style={{ position: "fixed", right: 16, bottom: showBox ? 300 : 16, zIndex: 60, width: 420, overflow: "hidden",
        height: showPanel ? `min(680px, calc(100vh - ${(showBox ? 300 : 16) + 64}px))` : 0,
        borderRadius: 12, boxShadow: showPanel ? "0 12px 40px rgba(43,33,24,.25)" : "none", background: R.card }}>
        {/* a slim bar over the panel: ⌄ slides it down out of the way (it stays signed in) */}
        <div style={{ height: 34, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 6px 0 14px",
          background: R.espresso, color: "#fff", fontSize: 12.5, fontWeight: 700 }}>
          <span>Agentive panel</span>
          <button onClick={() => setShowPanel(false)} title="Minimise" aria-label="Minimise the Agentive panel"
            style={{ background: "transparent", border: 0, color: "#fff", cursor: "pointer", padding: "4px 8px", display: "grid", placeItems: "center" }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
          </button>
        </div>
        <iframe ref={frame} src={`${PANEL}/`} title="Agentive panel" allow="microphone; autoplay" style={{ width: 420, height: "calc(100% - 34px)", minHeight: 360, border: 0, display: "block" }} />
      </div>

      <div style={{ position: "fixed", right: 16, bottom: 16, zIndex: 61, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
        {showBox && lead && (
          <div role="dialog" aria-label="Call" style={{ width: 340, background: R.card, border: `1px solid ${R.line}`, borderRadius: 14,
            boxShadow: "0 12px 40px rgba(43,33,24,.22)", overflow: "hidden" }}>
            <div style={{ background: ended || error ? R.espresso : live ? R.good : R.espresso, color: "#fff", padding: "12px 14px", display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ width: 34, height: 34, borderRadius: 17, background: "rgba(255,255,255,.18)", display: "grid", placeItems: "center" }}><Icon name="phone" size={17} /></span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lead.name || "Lead"}</div>
                <div style={{ fontSize: 12.5, opacity: .85, fontVariantNumeric: "tabular-nums" }}>{groupPhone(lead.phone10)}</div>
              </div>
              {(ended || error) && <button onClick={() => { setLead(null); setCall(null); setError(""); }} aria-label="Close" style={{ ...ghost, color: "#fff" }}>✕</button>}
            </div>
            <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
              <div aria-live="polite" style={{ fontSize: 14, fontWeight: 600, color: error ? R.bad : R.ink }}>{status}</div>
              {!extension && <div style={{ fontSize: 12, color: R.bad }}>CallFlow&apos;s Chrome extension isn&apos;t running in the Agentive panel: turn it on in chrome://extensions and reload.</div>}
              {call?.state === "member_ringing" && (
                <div style={{ display: "flex", gap: 6 }}>
                  <button style={btn(R.good, true)} onClick={() => tellPanel({ kind: "answer" })}>Answer</button>
                  <button style={btn(R.bad)} disabled={busy} onClick={() => act("hangup")}>Cancel</button>
                </div>
              )}
              {live && call?.state !== "hanging_up" && call?.state !== "member_ringing" && (
                <div style={{ display: "flex", gap: 6 }}>
                  <button style={btn(muted ? R.bad : undefined)} disabled={call?.state !== "in_progress" && call?.state !== "held"}
                    onClick={() => tellPanel({ kind: "mute" })}>{muted ? "Unmute" : "Mute"}</button>
                  <button style={btn()} disabled={busy || (call?.state !== "in_progress" && call?.state !== "held")}
                    onClick={() => act(call?.state === "held" ? "unhold" : "hold")}>{call?.state === "held" ? "Resume" : "Hold"}</button>
                  <button style={btn(R.bad, true)} disabled={busy} onClick={() => act("hangup")}>Hang up</button>
                </div>
              )}
              {live && call?.state !== "hanging_up" && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: R.mute }}>
                  <span style={{ whiteSpace: "nowrap" }}>Lead&apos;s volume</span>
                  <input type="range" min={0.25} max={4} step={0.25} value={volume} aria-label="Lead's volume"
                    onChange={(e) => changeVolume(Number(e.target.value))} style={{ flex: 1, accentColor: R.good }} />
                  <span style={{ width: 40, textAlign: "right", fontVariantNumeric: "tabular-nums", color: R.ink, fontWeight: 600 }}>{Math.round(volume * 100)}%</span>
                </label>
              )}
              {ended && (
                <button style={btn(R.out, true)} onClick={() => pathname === "/dashboard/crm" ? window.dispatchEvent(new CustomEvent("cf-open-lead", { detail: lead.id })) : router.push(`/dashboard/crm?lead=${lead.id}`)}>Update status</button>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

const ghost: CSSProperties = { background: "transparent", border: 0, cursor: "pointer", fontSize: 15, fontFamily: "inherit" };
const btn = (color?: string, solid = false): CSSProperties => ({
  flex: 1, height: 36, borderRadius: 9, cursor: "pointer", fontFamily: "inherit", fontWeight: 700, fontSize: 13,
  border: `1px solid ${color ?? R.line}`, background: solid ? color : R.soft, color: solid ? "#fff" : color ?? R.ink,
});
