
import { connectDB } from "../lib/db.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  try {
    const mongoose = await connectDB();

    // Actual MongoDB ping test
    await mongoose.connection.db.admin().ping();

    return res.status(200).json({
      ok: true,
      service: "NoteMap AI API",
      database: "Connected",
      message: "MongoDB connection successful!",
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error("Health check failed:", error.message);

    return res.status(503).json({
      ok: false,
      service: "NoteMap AI API",
      database: "Disconnected",
      message: "Database connection failed. Check server configuration."
    });
  }
}
