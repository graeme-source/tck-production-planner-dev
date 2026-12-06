/**
 * The page Claude's "Connect" opens (Graeme, 2 Dec 2026): sign in to the
 * Planner (the Planner's own /api/auth/login — no second copy of the login),
 * then Allow or Deny. Only the founder's account gets a code; anyone else is
 * told so and Claude is sent back "access_denied". A CSRF token in the
 * session guards the Allow button.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { randomBytes, timingSafeEqual } from "crypto";
import { createCode, decideRequest, getClient, getOpenRequest } from "./oauth-store";
import { isConnectorUser } from "./oauth-provider";
import { consentCsp, redirectWith } from "./oauth-rules";

const router: IRouter = Router();

// Replaces the Planner-wide policy for these pages only: Allow must be able
// to send the browser back to Claude (see consentCsp).
router.use((_req, res, next) => {
  res.setHeader("Content-Security-Policy", consentCsp({ production: process.env["NODE_ENV"] === "production" }));
  next();
});

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#f6f7f4;color:#1f2421;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
  .card{background:#fff;border-radius:20px;box-shadow:0 10px 30px rgba(0,0,0,.08);padding:28px;max-width:440px;width:100%}
  h1{font-size:1.35rem;margin:0 0 8px} p,li{line-height:1.5;color:#3b423e} ul{padding-left:20px}
  label{display:block;font-weight:600;margin:12px 0 4px} input{width:100%;box-sizing:border-box;padding:12px;border:2px solid #dfe3dc;border-radius:12px;font-size:1rem}
  .row{display:flex;gap:10px;margin-top:20px} button{flex:1;padding:14px;border-radius:12px;border:0;font-size:1rem;font-weight:700;cursor:pointer}
  .allow{background:#7cb342;color:#fff} .deny{background:#eceee9;color:#1f2421} .err{color:#c62828;font-weight:600}
</style></head><body><div class="card">${body}</div></body></html>`;
}

function csrfFor(req: Request): string {
  const s = req.session as unknown as { mcpCsrf?: string };
  if (!s.mcpCsrf) s.mcpCsrf = randomBytes(24).toString("base64url");
  return s.mcpCsrf;
}

function csrfOk(req: Request, given: unknown): boolean {
  const want = (req.session as unknown as { mcpCsrf?: string }).mcpCsrf;
  if (!want || typeof given !== "string" || given.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(want));
}

router.get("/consent", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const id = typeof req.query["r"] === "string" ? req.query["r"] : "";
  const request = id ? await getOpenRequest(id) : null;
  if (!request) {
    res.status(400).send(page("Link expired", `<h1>This link has expired</h1><p>Go back to Claude and press Connect again.</p>`));
    return;
  }
  const userId = req.session.userId;
  if (!userId) {
    // Sign in with the Planner's own login, then reload this page.
    res.send(page("Sign in to the TCK Planner", `
      <h1>Sign in to the TCK Planner</h1>
      <p>Claude is asking to read your Planner figures. Sign in first.</p>
      <form id="f"><label for="e">Email</label><input id="e" type="email" autocomplete="username" required>
      <label for="p">Password</label><input id="p" type="password" autocomplete="current-password" required>
      <p id="m" class="err"></p><div class="row"><button class="allow" type="submit">Sign in</button></div></form>
      <script>
        document.getElementById("f").addEventListener("submit", async function (ev) {
          ev.preventDefault();
          var m = document.getElementById("m"); m.textContent = "";
          var r = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: document.getElementById("e").value, password: document.getElementById("p").value }) });
          if (r.ok) { location.reload(); } else { m.textContent = "That email and password didn't work."; }
        });
      </script>`));
    return;
  }
  const client = await getClient(request.clientId);
  const allowed = await isConnectorUser(userId);
  const csrf = csrfFor(req);
  req.session.save(() => {
    if (!allowed) {
      res.status(403).send(page("Not available", `
        <h1>Only the founder's account can connect</h1>
        <p>This connector reads the business's finances, so it's limited to one account.</p>
        <form method="post" action="/mcp-auth/consent"><input type="hidden" name="r" value="${esc(id)}"><input type="hidden" name="csrf" value="${esc(csrf)}">
        <div class="row"><button class="deny" name="decision" value="deny">Back to Claude</button></div></form>`));
      return;
    }
    res.send(page("Allow Claude to read the TCK Planner?", `
      <h1>Allow ${esc(client?.client_name ?? "Claude")} to read the TCK Planner?</h1>
      <p>Read-only. It can see:</p>
      <ul><li>P&amp;L, balance sheet and cash position</li><li>Sales, customers (totals only) and cohorts</li>
      <li>Production, capacity and staffing hours</li><li>Ad spend and email revenue</li>
      <li>Any other record in the Planner, including stock, recipes, purchasing and the People section</li></ul>
      <p>It can't change, send or delete anything, and it never sees customer names, emails or addresses, or anyone's password, PIN or keys.</p>
      <form method="post" action="/mcp-auth/consent"><input type="hidden" name="r" value="${esc(id)}"><input type="hidden" name="csrf" value="${esc(csrf)}">
      <div class="row"><button class="deny" name="decision" value="deny">Deny</button><button class="allow" name="decision" value="allow">Allow</button></div></form>`));
  });
});

router.post("/consent", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = typeof body["r"] === "string" ? body["r"] : "";
  if (!csrfOk(req, body["csrf"])) { res.status(403).send(page("Try again", `<h1>Please try again</h1><p>Go back to Claude and press Connect again.</p>`)); return; }
  const request = id ? await getOpenRequest(id) : null;
  if (!request || !(await decideRequest(id))) {
    res.status(400).send(page("Link expired", `<h1>This link has expired</h1><p>Go back to Claude and press Connect again.</p>`));
    return;
  }
  const { params } = request;
  const userId = req.session.userId;
  const allow = body["decision"] === "allow" && !!userId && (await isConnectorUser(userId));
  if (!allow) {
    res.redirect(302, redirectWith(params.redirectUri, { error: "access_denied", error_description: "Not authorised", state: params.state }));
    return;
  }
  const code = await createCode({ clientId: request.clientId, userId: userId!, params });
  res.redirect(302, redirectWith(params.redirectUri, { code, state: params.state }));
});

export default router;
