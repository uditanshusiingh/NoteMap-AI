import { checkoutHandler, verifyHandler } from "../lib/pro-handlers.js";

export default async function handler(req, res) {
  const action = String(
    req.query?.action ||
    new URL(req.url || "/", "http://localhost").searchParams.get("action") ||
    ""
  ).toLowerCase();

  if (action === "checkout") return checkoutHandler(req, res);
  if (action === "verify") return verifyHandler(req, res);

  res.setHeader("Allow", "GET, POST");
  return res.status(404).json({ error: "Unknown Pro API action." });
}
