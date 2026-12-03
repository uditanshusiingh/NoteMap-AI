import { connectDB } from "./db.js";
import { getAuthenticatedUser } from "../api/auth.js";
import { PlanUsage } from "./models.js";

export const FREE_PLAN_LIMITS = Object.freeze({ notes: 5, diagrams: 3, quizzes: 3 });

export async function enforcePlanQuota(req, res, feature) {
  const limit = FREE_PLAN_LIMITS[feature];
  if (!limit) return true;
  const user = await getAuthenticatedUser(req);
  if (!user) return true; // Guests can try the product; anonymous abuse is handled by endpoint rate limits.
  if (user.plan === "pro" && user.subscriptionStatus === "active") return true;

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
    code: "FREE_PLAN_LIMIT_REACHED",
    feature,
    limit,
    plan: "free"
  });
  return false;
}
