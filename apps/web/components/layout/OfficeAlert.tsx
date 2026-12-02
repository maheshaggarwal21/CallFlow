"use client";

// Bottom-right popup when an office's KoreCall stops sending recordings (client, 2 Dec 2026): red while an office has
// sent nothing for 15 min in office hours, green for 15 s when recordings come back. A User sees the office they are
// connected at; Admins and the Super Admin see both. Also a desktop notification when the tab isn't in front and
// the browser allows it. The server decides (GET /system/office-alert, the same rule as the alert email).
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import { R } from "@/components/report/kit";

type Alert = { offices: string[]; down: { office: number; since: string }[] };
const SNOOZE_MS = 10 * 60_000;   // a closed red popup comes back after 10 min if the office is still silent
const clock = (iso: string | number) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const names = (os: number[]) => os.map((o) => `Office ${o}`).join(" and ");

function desktop(title: string, body: string) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    if (!document.hidden && document.hasFocus()) return;   // the popup on the page is enough
    new Notification(title, { body, tag: "callflow-office-alert" });
  } catch { /* some browsers only allow notifications from a service worker: the popup still shows */ }
}

export default function OfficeAlert() {
  const { data } = useSWR<Alert>("/system/office-alert", fetcher, { refreshInterval: 30_000, refreshWhenHidden: true });
  const [snoozed, setSnoozed] = useState<{ key: string; until: number } | null>(null);
  const [back, setBack] = useState<{ offices: number[]; at: number } | null>(null);
  const [perm, setPerm] = useState<NotificationPermission | "none">("none");
  const prev = useRef<number[] | null>(null);
  useEffect(() => { try { setPerm("Notification" in window ? Notification.permission : "none"); } catch { setPerm("none"); } }, []);

  const down = data?.down ?? [];
  const downKey = down.map((d) => d.office).join(",");
  useEffect(() => {
    if (!data) return;
    const now = down.map((d) => d.office);
    const before = prev.current;
    prev.current = now;
    if (!before) return;   // first answer after opening the page: no "back" for something we never showed
    const started = now.filter((o) => !before.includes(o));
    const ended = before.filter((o) => !now.includes(o));
    if (started.length) desktop(`${names(started)}: no call recordings`, `Nothing has arrived since ${clock(down.find((d) => d.office === started[0])!.since)}. Calls stay saved in KoreCall.`);
    if (ended.length) {
      setBack({ offices: ended, at: Date.now() });
      desktop(`${names(ended)}: recordings arriving again`, "Call recordings are reaching CallFlow again.");
    }
  }, [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!back) return; const t = setTimeout(() => setBack(null), 15_000); return () => clearTimeout(t); }, [back]);

  const showRed = down.length > 0 && !(snoozed && snoozed.key === downKey && Date.now() < snoozed.until);
  if (!showRed && !back) return null;
  const first = down.reduce((a, d) => (d.since < a ? d.since : a), down[0]?.since ?? "");
  const mins = first ? Math.max(15, Math.round((Date.now() - Date.parse(first)) / 60_000)) : 0;

  return (
    <div style={{ position: "fixed", right: 16, bottom: 16, zIndex: 1000, display: "grid", gap: 10, width: 360, maxWidth: "calc(100vw - 32px)" }}>
      {showRed && (
        <section role="alert" style={card("#b42318")}>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
            <span aria-hidden className="cf-pulse" style={dot("#b42318", true)} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 800, fontSize: 14.5, color: R.ink }}>{names(down.map((d) => d.office))}: no call recordings</div>
              <p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.45, color: R.ink }}>
                Nothing has reached CallFlow since <b>{clock(first)}</b> ({mins} min). Your calls are still saved in KoreCall.
                Please tell your admin, or restart the KoreCall box and the internet router.
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <button type="button" onClick={() => setSnoozed({ key: downKey, until: Date.now() + SNOOZE_MS })} style={btn(false)}>Close for 10 min</button>
                {perm === "default" && (
                  <button type="button" style={btn(true)}
                    onClick={() => { Notification.requestPermission().then(setPerm).catch(() => setPerm("denied")); }}>Turn on desktop alerts</button>
                )}
              </div>
            </div>
          </div>
        </section>
      )}
      {back && (
        <section role="status" style={card("#1f7a3a")}>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <span aria-hidden style={dot("#1f7a3a", false)} />
            <div style={{ flex: 1, fontSize: 13.5, color: R.ink }}>
              <b>{names(back.offices)}</b>: call recordings are arriving again ({clock(back.at)}).
            </div>
            <button type="button" aria-label="Close" onClick={() => setBack(null)} style={{ ...btn(false), padding: "2px 8px" }}>✕</button>
          </div>
        </section>
      )}
      <style>{`@keyframes cf-pulse{0%{box-shadow:0 0 0 0 rgba(180,35,24,.45)}70%{box-shadow:0 0 0 9px rgba(180,35,24,0)}100%{box-shadow:0 0 0 0 rgba(180,35,24,0)}}
        @media (prefers-reduced-motion: reduce){.cf-pulse{animation:none!important}}`}</style>
    </div>
  );
}

const card = (accent: string): React.CSSProperties => ({
  background: R.card, border: `1px solid ${R.line}`, borderLeft: `5px solid ${accent}`, borderRadius: 12, padding: "12px 14px",
  boxShadow: "0 10px 30px rgba(40,25,10,.18), 0 2px 6px rgba(40,25,10,.08)",
});
const dot = (c: string, pulse: boolean): React.CSSProperties => ({
  flex: "0 0 auto", width: 12, height: 12, marginTop: pulse ? 4 : 0, borderRadius: "50%", background: c, animation: pulse ? "cf-pulse 1.6s infinite" : undefined,
});
const btn = (primary: boolean): React.CSSProperties => ({
  border: `1px solid ${primary ? "#4a3527" : R.line}`, background: primary ? "#4a3527" : "transparent", color: primary ? "#fff" : R.ink,
  borderRadius: 8, padding: "5px 10px", fontSize: 12.5, fontWeight: 700, cursor: "pointer",
});
