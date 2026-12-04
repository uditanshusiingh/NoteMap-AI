import { connectDB } from "./db.js";
import { getAuthenticatedUser } from "./api-handlers/auth.js";
import { PlanUsage } from "./models.js";

export const FREE_PLAN_LIMITS = Object.freeze({ notes: 5, diagrams: 3, quizzes: 3, flashcards: 10, mediaTranscriptions: 5 });

/**
 * Guest access is intentionally limited to the public YouTube-notes route.
 * Every other AI feature requires a server-verified account session.
 */
export async function enforcePlanQuota(req, res, feature, { consume = true } = {}) {
  const limit = FREE_PLAN_LIMITS[feature];
  if (!limit) {
    res.status(400).json({ error: "Unknown feature quota." });
    return false;
  }

  let user;
  try { user = await getAuthenticatedUser(req); }
  catch (error) {
    console.error("[PLAN ACCESS] Session verification failed:", error.message);
    res.status(503).json({ error: "Authentication service is temporarily unavailable." });
    return false;
  }
  req.authenticatedUser = user || null;
  req.isGuest = !user;

  if (!user) {
    if (feature === "notes") return true;
    res.status(401).json({ error: "Please log in to use this feature.", code: "AUTHENTICATION_REQUIRED" });
    return false;
  }

  const subscriptionActive = user.plan === "pro" &&
    user.subscriptionStatus === "active" &&
    user.subscriptionExpiresAt &&
    new Date(user.subscriptionExpiresAt).getTime() > Date.now();
  if (subscriptionActive || !consume) return true;

  await connectDB();
  const day = new Date().toISOString().slice(0, 10);
  const usage = await PlanUsage.findOneAndUpdate(
    { userId: user._id, feature, day },
    { $inc: { count: 1 }, $setOnInsert: { userId: user._id, feature, day } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  if (usage.count <= limit) return true;

  await PlanUsage.updateOne({ _id: usage._id, count: { $gt: limit } }, { $inc: { count: -1 } });
  res.status(429).json({
    error: `You've reached your Free plan limit of ${limit} ${feature} per day. Explore NoteMap AI Pro for higher limits.`,
    code: "FREE_PLAN_LIMIT_REACHED", feature, limit, plan: "free"
  });
  return false;
}


export async function requireAuthenticatedFeature(req, res) {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: "Please log in to use this feature.", code: "AUTHENTICATION_REQUIRED" });
      return null;
    }
    req.authenticatedUser = user;
    req.isGuest = false;
    return user;
  } catch (error) {
    console.error("[AUTHORIZATION] Session verification failed:", error.message);
    res.status(503).json({ error: "Authentication service is temporarily unavailable." });
    return null;
  }
}
