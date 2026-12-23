"use client";

// Incoming calls on the Agentive number (client, 22 Dec 2026). Agentive does not push "someone is calling" to a CRM yet,
// but the embedded panel announces the caller ("Incoming call · 916005371282") and CallFlow's Chrome extension (0.8.0)
// passes that on. This card shows who is calling, opens their lead form, and lets the rep answer, mute and hang up.
// A number nobody has is offered as a new lead (never created without the rep's click).
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { R } from "@/components/report/kit";
import { groupPhone } from "@/lib/crm";
import { callActions, getCallSnap, setCallSnap, useCallPart } from "@/lib/callStore";
import { AGENTIVE_ENABLED, callLead } from "./CallDock";
import { Icon } from "./icons";

const PANEL = "https://voice.agentive.co.in";
type Lead = { id: string; name: string | null; phone10: string };
type Inc = { phone10: string | null; lead: Lead | null; looked: boolean; state: "ringing" | "talking" | "ended" | "missed"; at: number; busy?: boolean; error?: string; talkSince?: number };

/** "Incoming call · 916005371282" → "6005371282" (the last 10 digits), or null. */
const phoneIn = (text: string) => { const d = (text.match(/\+?\d[\d\s-]{8,}\d/)?.[0] ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : null; };
const RING_MAX_MS = 90_000;   // a ring that nothing ever ended (a lost message) closes itself

export default function IncomingCall() {
  const router = useRouter();
  const pathname = usePathname();
  const [inc, setInc] = useState<Inc | null>(null);
  const openLead = useCallback((id: string) => {
    if (pathname === "/dashboard/crm") window.dispatchEvent(new CustomEvent("cf-open-lead", { detail: id })); else router.push(`/dashboard/crm?lead=${id}`);
  }, [pathname, router]);
  const seenAt = useRef(0);

  // what the panel tells us
  useEffect(() => {
    if (!AGENTIVE_ENABLED) return;
    const on = (e: MessageEvent) => {
      if (e.origin !== PANEL || e.data?.source !== "agentive-panel") return;
      const k = String(e.data.kind);
      const snap = getCallSnap();
      // the panel also rings for the rep's OWN outgoing calls from CallFlow: those are not incoming
      const ours = snap.live || Date.now() - snap.startedAt < 100_000;
      if (k === "notification" && /incoming call/i.test(String(e.data.title))) {
        if (ours) return;
        const p = phoneIn(`${e.data.title} ${e.data.body ?? ""}`);
        setInc((c) => c && (c.state === "ringing" || c.state === "talking") ? { ...c, phone10: c.phone10 ?? p } : { phone10: p, lead: null, looked: false, state: "ringing", at: Date.now() });
      } else if (k === "ringing") {
        if (ours) return;
        setInc((c) => c && (c.state === "ringing" || c.state === "talking") ? c : { phone10: null, lead: null, looked: false, state: "ringing", at: Date.now() });
      } else if (k === "answered" || k === "in-call") setInc((c) => (c && c.state === "ringing" ? { ...c, state: "talking", talkSince: Date.now() } : c));
      else if (k === "ring-stopped") setInc((c) => (c && c.state === "ringing" ? { ...c, state: "missed" } : c));
      else if (k === "call-ended") setInc((c) => (c && c.state === "talking" ? { ...c, state: "ended" } : c));
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);

  // who is it: find the lead, and open its form (the form opens in front, like for an outgoing call)
  useEffect(() => {
    if (!inc?.phone10 || inc.looked) return;
    const phone = inc.phone10;
    seenAt.current = inc.at;
    setInc((c) => (c && c.phone10 === phone ? { ...c, looked: true } : c));
    api.post<{ lead: Lead | null }>("/crm/calls/inbound", { phone }).then((r) => {
      setInc((c) => (c && c.phone10 === phone ? { ...c, lead: r.lead } : c));
      // the form opens in front only when no lead form is open: a ring must never swap a form someone is typing in
      if (r.lead && !document.querySelector('[role="dialog"][aria-label="Lead"]')) openLead(r.lead.id);
    }).catch(() => {});
  }, [inc, openLead]);

  // the tab says so while it rings; a ring nothing ended closes itself
  useEffect(() => {
    if (inc?.state !== "ringing") return;
    const title = document.title;
    let on = true;
    const flash = setInterval(() => { document.title = on ? "📞 Incoming call" : title; on = !on; }, 900);
    const stale = setTimeout(() => setInc((c) => (c && c.state === "ringing" ? { ...c, state: "missed" } : c)), RING_MAX_MS);
    return () => { clearInterval(flash); clearTimeout(stale); document.title = title; };
  }, [inc?.state]);

  // the lead form's call bar shows this call too (Answer, Mute, Hang up, volume); then this card steps aside for that lead
  useEffect(() => {
    setCallSnap({ inbound: inc ? { state: inc.state, leadId: inc.lead?.id ?? null, phone10: inc.phone10, talkSince: inc.talkSince ?? null } : null });
  }, [inc]);
  useEffect(() => () => setCallSnap({ inbound: null }), []);
  const barLead = useCallPart((s) => s.barLead);
  const muted = useCallPart((s) => s.muted);

  // that lead's status was saved: a finished or missed incoming call's card has done its job (otherwise it stays, with its cross)
  const incRef = useRef<Inc | null>(null);
  incRef.current = inc;
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string | null>).detail;
      const c = incRef.current;
      if (c && (c.state === "ended" || c.state === "missed") && id && c.lead?.id === id) setInc(null);
    };
    window.addEventListener("cf-outcome-saved", on);
    return () => window.removeEventListener("cf-outcome-saved", on);
  }, []);

  // the call is over: the sidebar light must stop saying "On a call"
  const over = inc?.state === "ended" || inc?.state === "missed";
  useEffect(() => { if (over) window.dispatchEvent(new Event("cf-agentive-refresh")); }, [over]);

  if (!AGENTIVE_ENABLED || !inc) return null;
  if (inc.lead && barLead === inc.lead.id) return null;   // that lead's form is open: its call bar carries the call

  const create = async () => {
    if (!inc.phone10) return;
    setInc({ ...inc, busy: true, error: undefined });
    try {
      const r = await api.post<{ lead: Lead | null }>("/crm/calls/inbound", { phone: inc.phone10, create: true });
      setInc((c) => (c ? { ...c, lead: r.lead, busy: false } : c));
      if (r.lead) openLead(r.lead.id);
    } catch (e) { setInc((c) => (c ? { ...c, busy: false, error: (e as Error).message } : c)); }
  };
  const who = inc.lead?.name || (inc.phone10 ? groupPhone(inc.phone10) : "Unknown caller");
  const head = inc.state === "ringing" ? R.out : inc.state === "talking" ? R.good : R.espresso;
  const title = inc.state === "ringing" ? "Incoming call" : inc.state === "talking" ? "On call" : inc.state === "ended" ? "Call ended" : "Missed call";

  return (
    <div role="alertdialog" aria-label="Incoming call" style={{ position: "fixed", right: 16, bottom: 16, zIndex: 70, width: 340, background: R.card, border: `1px solid ${R.line}`,
      borderRadius: 14, boxShadow: "0 16px 48px rgba(43,33,24,.32)", overflow: "hidden" }}>
      <div style={{ background: head, color: "#fff", padding: "12px 14px", display: "flex", gap: 10, alignItems: "center" }}>
        <span style={{ width: 34, height: 34, borderRadius: 17, background: "rgba(255,255,255,.2)", display: "grid", placeItems: "center" }}><Icon name="phone" size={17} /></span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 11, letterSpacing: ".1em", textTransform: "uppercase", opacity: .85, fontWeight: 700 }}>{title}</div>
          <div style={{ fontWeight: 800, fontSize: 16, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{who}</div>
          {inc.lead?.name && inc.phone10 && <div style={{ fontSize: 12.5, opacity: .85, fontVariantNumeric: "tabular-nums" }}>{groupPhone(inc.phone10)}</div>}
        </div>
        {inc.state !== "ringing" && inc.state !== "talking" && <button onClick={() => setInc(null)} aria-label="Close" style={{ background: "transparent", border: 0, color: "#fff", fontSize: 16, cursor: "pointer" }}>✕</button>}
      </div>
      <div style={{ padding: "12px 14px", display: "grid", gap: 10 }}>
        {inc.state === "ringing" && !inc.phone10 && <div style={{ fontSize: 13, color: R.mute }}>The caller&apos;s number isn&apos;t shown yet.</div>}
        {inc.phone10 && inc.looked && !inc.lead && <div style={{ fontSize: 13, color: R.mute }}>Not in the CRM yet.</div>}
        {inc.error && <div role="alert" style={{ fontSize: 13, color: R.bad }}>{inc.error}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {inc.state === "ringing" && <>
            <button style={btn(R.good, true)} onClick={() => callActions.answer()}>Answer</button>
            <button style={btn(R.bad)} onClick={() => setInc(null)} title="Hide this card (the panel keeps ringing until it is answered or stops)">Hide</button>
          </>}
          {inc.state === "talking" && <>
            <button style={btn(muted ? R.bad : undefined)} onClick={() => callActions.mute()}>{muted ? "Unmute" : "Mute"}</button>
            <button style={btn(R.bad, true)} onClick={() => callActions.tell({ kind: "hangup" })}>Hang up</button>
          </>}
          {inc.state === "missed" && inc.lead && <button style={btn(R.good, true)} onClick={() => { const l = inc.lead!; setInc(null); callLead(l); }}>Call back</button>}
          {inc.lead ? <button style={btn(inc.state === "ended" ? R.out : undefined, inc.state === "ended")} onClick={() => openLead(inc.lead!.id)}>{inc.state === "ended" ? "Update status" : "Open lead"}</button>
            : inc.phone10 && inc.looked ? <button style={btn(R.out, true)} disabled={inc.busy} onClick={create}>{inc.busy ? "Creating…" : "Create lead & open"}</button> : null}
        </div>
      </div>
    </div>
  );
}

const btn = (color?: string, solid = false): CSSProperties => ({
  flex: 1, minWidth: 90, height: 36, borderRadius: 9, cursor: "pointer", fontFamily: "inherit", fontWeight: 700, fontSize: 13,
  border: `1px solid ${color ?? R.line}`, background: solid ? color : R.soft, color: solid ? "#fff" : color ?? R.ink,
});
