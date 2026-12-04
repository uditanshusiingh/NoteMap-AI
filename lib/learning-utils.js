const DAY_MS = 24 * 60 * 60 * 1000;
export function normalizeDailyGoal(value) {
  const goal = Number(value);
  if (!Number.isInteger(goal) || goal < 10 || goal > 600) throw new Error("Daily goal must be between 10 and 600 minutes.");
  return goal;
}
export const LEARNING_COLLECTIONS = Object.freeze([
  "notes", "collections", "studyPlans", "quizAttempts", "flashcards", "bookmarks",
  "knowledgeGraph", "pomodoroSessions", "calendarEvents", "studyEvents", "templates"
]);
export function calculateNextReview(card, rating, now = new Date()) {
  if (!["again", "hard", "good", "easy"].includes(rating)) throw new Error("Invalid review rating.");
  const previousInterval = Math.max(0, Number(card.intervalDays) || 0);
  const previousEase = Math.min(3, Math.max(1.3, Number(card.easeFactor) || 2.5));
  let intervalDays;
  let easeFactor = previousEase;
  let repetitions = Math.max(0, Number(card.repetitions) || 0);
  if (rating === "again") {
    intervalDays = 1;
    repetitions = 0;
    easeFactor = Math.max(1.3, previousEase - 0.2);
  } else if (rating === "hard") {
    intervalDays = Math.max(1, Math.ceil(previousInterval ? previousInterval * 1.2 : 1));
    repetitions += 1;
    easeFactor = Math.max(1.3, previousEase - 0.15);
  } else if (rating === "good") {
    intervalDays = repetitions === 0 ? 1 : repetitions === 1 ? 3 : Math.max(1, Math.ceil(previousInterval * easeFactor));
    repetitions += 1;
  } else {
    intervalDays = repetitions === 0 ? 2 : Math.max(2, Math.ceil(previousInterval * (easeFactor + 0.3)));
    repetitions += 1;
    easeFactor = Math.min(3, previousEase + 0.15);
  }
  return {
    intervalDays, easeFactor: Number(easeFactor.toFixed(2)), repetitions,
    lastReviewedAt: now.toISOString(),
    nextReviewAt: new Date(now.getTime() + intervalDays * DAY_MS).toISOString()
  };
}
export function searchWorkspace(workspace, query) {
  const needle = String(query || "").trim().toLocaleLowerCase();
  if (!needle) return [];
  const fields = ["notes", "collections", "studyPlans", "quizAttempts", "flashcards", "bookmarks", "templates"];
  const matches = [];
  for (const collection of fields) {
    for (const item of Array.isArray(workspace?.[collection]) ? workspace[collection] : []) {
      const haystack = [item.title, item.name, item.question, item.front, item.back, item.markdown, item.content, item.description, item.subject]
        .filter(value => typeof value === "string").join(" ").toLocaleLowerCase();
      if (haystack.includes(needle)) matches.push({ collection, id: String(item.id ?? ""), title: item.title || item.name || item.front || item.question || "Untitled", excerpt: String(item.markdown || item.content || item.back || item.description || "").slice(0, 180) });
      if (matches.length >= 100) return matches;
    }
  }
  return matches;
}
