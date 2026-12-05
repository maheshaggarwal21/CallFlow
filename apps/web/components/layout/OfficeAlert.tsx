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
  const askDesktop = () => { Notification.requestPermission().then(setPerm).catch(() => setPerm("denied")); };

  return (
    <div className="cf-oa" style={{ position: "fixed", right: 16, bottom: 16, zIndex: 1000, display: "grid", gap: 12, width: 380, maxWidth: "calc(100vw - 32px)" }}>
      {showRed && (
        <section role="alert" className="cf-oa-in" style={CARD}>
          {/* header: a recording's waveform running into a flat line, and how long it has been silent */}
          <header style={HEAD}>
            <Wave state="silent" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ color: "#fff", fontWeight: 800, fontSize: 15, lineHeight: 1.2 }}>{names(down.map((d) => d.office))}</div>
              <div style={{ color: "#f3c9c2", fontSize: 12.5, marginTop: 2 }}>No call recordings arriving</div>
            </div>
            <div style={{ textAlign: "right", lineHeight: 1 }} aria-label={`Silent for ${mins} minutes`}>
              <div style={{ color: R.gold, fontWeight: 800, fontSize: 26, fontVariantNumeric: "tabular-nums" }}>{mins}</div>
              <div style={{ color: "#d9c6ad", fontSize: 11, marginTop: 3 }}>min silent</div>
            </div>
          </header>
          <div style={{ padding: "12px 16px 14px" }}>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: R.ink }}>
              The last recording reached CallFlow at <b>{clock(first)}</b>. Calls made since then are safe in the KoreCall box.
            </p>
            <ol style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "grid", gap: 6 }}>
              {["Restart the KoreCall box", "Restart the internet router", "Tell your admin if it is still silent"].map((t, n) => (
                <li key={t} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, color: R.ink }}>
                  <span aria-hidden style={{ flex: "0 0 auto", width: 20, height: 20, borderRadius: "50%", background: "#f6ead6", color: "#8a5a17",
                    display: "grid", placeItems: "center", fontSize: 11.5, fontWeight: 800 }}>{n + 1}</span>{t}
                </li>
              ))}
            </ol>
            <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap", alignItems: "center" }}>
              {perm === "default" && <button type="button" className="cf-oa-btn" style={btn(true)} onClick={askDesktop}
                title="Your computer shows a notification even when CallFlow isn't the window in front">Notify me outside CallFlow</button>}
              <button type="button" className="cf-oa-btn" style={{ ...btn(false), marginLeft: "auto" }}
                onClick={() => setSnoozed({ key: downKey, until: Date.now() + SNOOZE_MS })}>Hide for 10 min</button>
            </div>
          </div>
        </section>
      )}
      {back && (
        <section role="status" className="cf-oa-in" style={CARD}>
          <header style={{ ...HEAD, padding: "12px 12px 12px 16px" }}>
            <Wave state="live" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ color: "#fff", fontWeight: 800, fontSize: 14.5 }}>{names(back.offices)} is back</div>
              <div style={{ color: "#bfe0b8", fontSize: 12.5, marginTop: 2 }}>Call recordings arriving again since {clock(back.at)}</div>
            </div>
            <button type="button" aria-label="Close" className="cf-oa-btn" onClick={() => setBack(null)}
              style={{ background: "transparent", border: 0, color: "#d9c6ad", fontSize: 18, lineHeight: 1, padding: 6, cursor: "pointer", borderRadius: 6 }}>×</button>
          </header>
          {/* drains over the 15 s before the card closes by itself */}
          <div aria-hidden style={{ height: 3, background: "#e7dccb" }}><div className="cf-oa-drain" style={{ height: "100%", background: "#6fbf5f" }} /></div>
        </section>
      )}
      <style>{`
        .cf-oa-in{animation:cf-oa-in .32s cubic-bezier(.2,.8,.2,1)}
        @keyframes cf-oa-in{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
        .cf-oa-drain{animation:cf-oa-drain 15s linear forwards;transform-origin:left}
        @keyframes cf-oa-drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}
        .cf-oa-blink{animation:cf-oa-blink 1.4s ease-in-out infinite}
        @keyframes cf-oa-blink{50%{opacity:.25}}
        .cf-oa-bar{animation:cf-oa-bar 1.1s ease-in-out infinite;transform-origin:center;transform-box:fill-box}
        @keyframes cf-oa-bar{50%{transform:scaleY(.45)}}
        .cf-oa-btn:focus-visible{outline:2px solid ${R.gold};outline-offset:2px}
        @media (prefers-reduced-motion: reduce){.cf-oa *{animation:none!important}}
      `}</style>
    </div>
  );
}

/** Five bars of a recording; "silent" = the bars run into a flat red line with a blinking dot at its end. */
function Wave({ state }: { state: "silent" | "live" }) {
  const bars = [6, 14, 22, 12, 18];
  const live = state === "live";
  return (
    <svg width="64" height="30" viewBox="0 0 64 30" aria-hidden style={{ flex: "0 0 auto" }}>
      {bars.map((h, i) => (
        <rect key={i} className={live ? "cf-oa-bar" : undefined} style={live ? { animationDelay: `${i * 0.12}s` } : undefined}
          x={i * 6 + 1} y={15 - h / 2} width="3" height={h} rx="1.5" fill={live ? "#8fd17f" : "#d9c6ad"} opacity={live ? 1 : 0.55 + i * 0.05} />
      ))}
      {live
        ? [10, 20, 8].map((h, i) => <rect key={`b${i}`} className="cf-oa-bar" style={{ animationDelay: `${(i + 5) * 0.12}s` }} x={31 + i * 6} y={15 - h / 2} width="3" height={h} rx="1.5" fill="#8fd17f" />)
        : <><line x1="31" y1="15" x2="58" y2="15" stroke="#f07a6a" strokeWidth="2.5" strokeLinecap="round" />
            <circle className="cf-oa-blink" cx="59" cy="15" r="3.5" fill="#f07a6a" /></>}
    </svg>
  );
}

const CARD: React.CSSProperties = {
  background: R.card, borderRadius: 14, overflow: "hidden", border: "1px solid #d8c8b0",
  boxShadow: "0 18px 40px -12px rgba(59,42,30,.45), 0 3px 8px rgba(59,42,30,.12)",
};
const HEAD: React.CSSProperties = { background: "#3b2a1e", display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" };
const btn = (primary: boolean): React.CSSProperties => ({
  border: `1px solid ${primary ? "#3b2a1e" : "#d8c8b0"}`, background: primary ? "#3b2a1e" : "transparent", color: primary ? "#fff" : R.ink,
  borderRadius: 8, padding: "6px 11px", fontSize: 12.5, fontWeight: 700, cursor: "pointer",
});
