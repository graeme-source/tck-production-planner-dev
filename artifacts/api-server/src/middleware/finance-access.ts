/**
 * The Finance door as middleware: the founder and the accountants, nobody
 * else (the rule is resolveFinanceAccess in routes/finance.ts). Used by the
 * P&L routes since the P&L became a Finance tab too (Graeme, 7 Dec 2026:
 * "so my accounting team can look at it as well"). Reading only — what the
 * P&L can change stays behind requireFounder.
 */
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { resolveFinanceAccess } from "../routes/finance";

export async function requireFinanceAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (await resolveFinanceAccess(req)) { next(); return; }
    res.status(403).json({ error: "Finance access required" });
  } catch (err) {
    console.error("[requireFinanceAccess] lookup failed:", err instanceof Error ? err.message : String(err));
    res.status(500).json({ error: "Internal server error" });
  }
}

/** Finance access opens the door; anyone else goes on to `otherwise` (which
 *  answers for them). A failed lookup is a refusal, never a pass. */
export function financeAccessOr(otherwise: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      if (await resolveFinanceAccess(req)) { next(); return; }
    } catch (err) {
      console.error("[financeAccessOr] lookup failed:", err instanceof Error ? err.message : String(err));
      res.status(500).json({ error: "Internal server error" });
      return;
    }
    await otherwise(req, res, next);
  };
}
