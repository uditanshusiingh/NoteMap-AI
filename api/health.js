import healthHandler from "../lib/api-handlers/health.js";

export const config = { api: { bodyParser: false }, maxDuration: 60 };

export default async function handler(req, res) {
  return healthHandler(req, res);
}
