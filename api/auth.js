import authHandler from "../lib/api-handlers/auth.js";

export const config = { api: { bodyParser: false }, maxDuration: 60 };

export default async function handler(req, res) {
  return authHandler(req, res);
}
