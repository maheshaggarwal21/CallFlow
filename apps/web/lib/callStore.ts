// What the call engine (components/crm/CallDock, mounted once in the dashboard frame) shares with the rest of the page:
// the sidebar's Agentive light and the call bar inside the lead form (client, 22 Dec 2026). A tiny external store, no library.
import { useSyncExternalStore } from "react";

/** no-extension: CallFlow's Chrome extension isn't answering; old-extension: it answers but is older than 0.7.0. */
export type PanelStatus = "unknown" | "no-extension" | "old-extension" | "signed-out" | "signed-in" | "ready";
export type CallLead = { id: string; name: string | null; phone10: string };
/** An incoming call on the Agentive number (components/crm/IncomingCall publishes it; the lead form's call bar shows it). */
export type InboundSnap = { state: "ringing" | "talking" | "ended" | "missed"; leadId: string | null; phone10: string | null; talkSince: number | null };
export type CallInfo = { id: string; lead_id: string; state: string; outcome: string | null; duration_sec: number | null; created_at: string };

export type CallSnap = {
  panel: PanelStatus;
  lead: CallLead | null;
  call: CallInfo | null;
  live: boolean; ended: boolean; error: string; text: string;
  muted: boolean; busy: boolean; volume: number;
  barLead: string | null; // the lead whose form is open with a call bar (the floating call box stays away then)
  inbound: InboundSnap | null;
  queued: CallLead | null; // pressed while the last call was still closing: called by itself once the line is free
  startedAt: number;      // when the rep last started an outgoing call (the panel's own ring for it must not look like an incoming call)
};
const initial: CallSnap = { panel: "unknown", lead: null, call: null, live: false, ended: false, error: "", text: "", muted: false, busy: false, volume: 2.5, barLead: null, inbound: null, queued: null, startedAt: 0 };

let snap = initial;
const subs = new Set<() => void>();
/** Replace the given fields; subscribers hear nothing when no value actually changed. */
export function setCallSnap(patch: Partial<CallSnap>) {
  const next = { ...snap, ...patch };
  if ((Object.keys(next) as (keyof CallSnap)[]).every((k) => Object.is(next[k], snap[k]))) return;
  snap = next;
  subs.forEach((f) => f());
}
export const getCallSnap = () => snap;
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** The engine's actions, filled in by CallDock on every render. */
export const callActions = {
  start: (_l: CallLead) => {}, hangup: () => {}, hold: () => {}, answer: () => {}, mute: () => {},
  volume: (_v: number) => {}, togglePanel: () => {}, close: () => {}, unqueue: () => {},
  /** send a command to the Agentive panel through the extension */
  tell: (_m: Record<string, unknown>) => {},
};

export const useCall = () => useSyncExternalStore(subscribe, () => snap, () => initial);
export const useCallPart = <T,>(pick: (s: CallSnap) => T) => useSyncExternalStore(subscribe, () => pick(snap), () => pick(initial));
