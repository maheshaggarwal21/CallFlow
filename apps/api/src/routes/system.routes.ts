import { Router } from "express";
import pool from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { quietOffices } from "../services/uploadWatch.service";
import { officeOfLine } from "../lib/uploadWatch";

const router = Router();

router.use(requireAuth);

router.get("/status", async (_req, res) => {
  const stateRes = await pool.query(
    "SELECT ftp_last_sync_at FROM system_state WHERE id = 1"
  );

  const row = stateRes.rows[0] || { ftp_last_sync_at: null };

  return res.json({
    ftp_last_sync_at: row.ftp_last_sync_at,
  });
});

// The popup when an office's KoreCall stops sending recordings (client, 2 Dec 2026): a User sees the office they are
// connected at today (none when working from home); Admins and the Super Admin see both offices.
router.get("/office-alert", async (req, res) => {
  const quiet = await quietOffices();
  let mine: ("1" | "2")[] = ["1", "2"];
  if (req.user!.role === "employee") {
    const { rows } = await pool.query("SELECT line_number FROM line_sessions WHERE employee_id = $1 AND status = 'connected' LIMIT 1", [req.user!.sub]);
    mine = rows[0] ? [String(officeOfLine(rows[0].line_number)) as "1" | "2"] : [];
  }
  return res.json({
    offices: mine,
    down: mine.filter((o) => quiet[o] !== null).map((o) => ({ office: Number(o), since: new Date(quiet[o]!).toISOString() })),
  });
});

export default router;
