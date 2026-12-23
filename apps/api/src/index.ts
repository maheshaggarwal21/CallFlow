import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import { errorHandler } from "./lib/asyncErrors";
import rateLimit from "express-rate-limit";
import authRoutes from "./routes/auth.routes";
import callsRoutes from "./routes/calls.routes";
import analyticsRoutes from "./routes/analytics.routes";
import employeesRoutes from "./routes/employees.routes";
import intercomsRoutes from "./routes/intercoms.routes";
import linesRoutes from "./routes/lines.routes";
import systemRoutes from "./routes/system.routes";
import audioRoutes from "./routes/audio.routes";
import studentsRoutes from "./routes/students.routes";
import paymentsRoutes from "./routes/payments.routes";
import reportsRoutes from "./routes/reports.routes";
import teamsRoutes from "./routes/teams.routes";
import connectRoutes from "./routes/connect.routes";
import { startSessionTidy } from "./services/lineSession.service";
import devRoutes from "./routes/dev.routes";
import crmRoutes from "./routes/crm.routes";
import aiRoutes from "./routes/ai.routes";
import { startAiJobs } from "./services/aiCalls.service";
import { DEV_UPLOADS_DIR } from "./services/storage.service";
import { startReportScheduler } from "./services/report.service";
import { startUploadWatch } from "./services/uploadWatch.service";
import { startDayCloser } from "./services/pay.service";
import { startPaidLeads } from "./services/paidLeads.service";
import payRoutes from "./routes/pay.routes";
import { callsRouter as agentiveCalls, seatsRouter as agentiveSeats, webhookRouter as agentiveWebhook } from "./routes/agentive.routes";
import { agentiveEnabled, startAgentiveJobs } from "./services/agentive.service";

dotenv.config();

const app = express();

// Required when running behind nginx/reverse-proxy: tells Express to trust
// the X-Forwarded-For header so rate limiters key on the real client IP,
// not nginx's 127.0.0.1 (which would bucket all users together).
app.set("trust proxy", 1);

// Allow both local dev and the deployed frontend domain.
// Setting WEB_ORIGIN REPLACES the default rather than adding to it, so the
// localhost fallback below is dead in every deployed environment — hence the
// explicit dev-only entries.
const allowedOrigins = (process.env.WEB_ORIGIN || "http://localhost:3000")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))  // strip any accidental trailing slash
  .filter(Boolean);

// Local dev talks to a deployed API often enough to be worth allowing, but only
// off-production — never widen the production allowlist to include localhost.
if (process.env.NODE_ENV !== "production") {
  for (const o of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
    if (!allowedOrigins.includes(o)) allowedOrigins.push(o);
  }
}

app.use(
  cors({
    origin: (origin, cb) => {
      // Allow requests with no Origin header (curl, mobile app, server-to-server)
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      // Disallowed origin is a CLIENT problem, so answer without the
      // Access-Control-Allow-Origin header and let the browser block it.
      // Passing an Error here instead made every stray request — including
      // internet background noise hitting the bare IP — surface as an
      // unhandled 500 with a stack trace in the error log.
      cb(null, false);
    },
    credentials: true,
  })
);
// Agentive's signed webhook needs the raw bytes, so it is mounted before the JSON parser (client, 22 Dec 2026)
const AGENTIVE_ON = agentiveEnabled() && process.env.CRM_ENABLED === "true";
if (AGENTIVE_ON) app.use("/api/v1/agentive", agentiveWebhook);
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());
app.use(
  rateLimit({
    windowMs: 60 * 1000,
    // 1000 a minute per address in production (all reps of an office share one address; 200 was hit on 23 Dec 2026 and blocked calls); a local test run may raise it (API_RATE_MAX), never in production
    max: process.env.NODE_ENV !== "production" && Number(process.env.API_RATE_MAX) > 0 ? Number(process.env.API_RATE_MAX) : 1000,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/calls", callsRoutes);
app.use("/api/v1/audio", audioRoutes);
app.use("/api/v1/analytics", analyticsRoutes);
app.use("/api/v1/employees", employeesRoutes);
app.use("/api/v1/intercoms", intercomsRoutes);
app.use("/api/v1/lines", linesRoutes);
app.use("/api/v1/system", systemRoutes);
app.use("/api/v1/students", studentsRoutes);
app.use("/api/v1/payments", paymentsRoutes);
app.use("/api/v1/reports", reportsRoutes);
app.use("/api/v1/teams", teamsRoutes);
app.use("/api/v1/connect", connectRoutes);
app.use("/api/v1/pay", payRoutes);

// CRM (lead follow-up) is off unless switched on per environment, so merging the
// code exposes nothing until its migrations have run.
const CRM_ENABLED = process.env.CRM_ENABLED === "true";
// calls from the CRM through Agentive (client, 22 Dec 2026); before crmRoutes so /crm/calls reaches it
if (AGENTIVE_ON) app.use("/api/v1/crm/calls", agentiveSeats);
if (AGENTIVE_ON) app.use("/api/v1/crm/calls", agentiveCalls);
if (CRM_ENABLED) app.use("/api/v1/crm", crmRoutes);
// after-5pm AI calls (client, 1 Dec 2026): OmniDim's tool + webhook; off until AI_AFTER5PM_ENABLED=true
if (CRM_ENABLED) app.use("/api/v1/ai", aiRoutes);

// Dev-only: serve local audio files + test helpers (disabled in production)
if (process.env.NODE_ENV !== "production") {
  app.use("/dev-audio", express.static(DEV_UPLOADS_DIR, {
    setHeaders: (res) => {
      res.set("Access-Control-Allow-Origin", allowedOrigins[0]);
      res.set("Accept-Ranges", "bytes");
    },
  }));
  app.use("/api/v1/dev", devRoutes);
  console.log(`[DEV] Local audio served from: ${DEV_UPLOADS_DIR}`);
}

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use(errorHandler);

const port = Number(process.env.PORT || 4000);
app.listen(port, () => {
  console.log(`API listening on port ${port}`);
  startReportScheduler();
  // daily salary: save each day's targets just after it ends (production only; tests close days on request)
  if (process.env.NODE_ENV === "production") startDayCloser();
  // mails when an office's KoreCall stops sending recordings (client, 21 Nov 2026)
  if (process.env.NODE_ENV === "production") startUploadWatch();
  if (process.env.NODE_ENV === "production") startSessionTidy();
  if (process.env.NODE_ENV === "production" && CRM_ENABLED) startAiJobs();
  // a school-site payment marks its lead Joined (client, 6 Dec 2026)
  if (process.env.NODE_ENV === "production" && CRM_ENABLED) startPaidLeads();
  if (AGENTIVE_ON) {
    const missing = ["AGENTIVE_API_KEY", "AGENTIVE_SECRET_KEY"].filter((k) => !process.env[k]);
    if ((process.env.AGENTIVE_WEBHOOK_SECRET ?? "").length < 32) missing.push("AGENTIVE_WEBHOOK_SECRET (32+ chars)");
    if (missing.length) console.error(`[agentive] ENABLED but missing: ${missing.join(", ")}`);
    startAgentiveJobs();
  }
});
