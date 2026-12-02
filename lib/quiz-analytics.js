export function summarizeQuizPerformance(attempts = []) {
  const grouped = new Map();
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    const topic = String(attempt?.topic || "").trim();
    const total = Number(attempt?.total), correct = Number(attempt?.correct);
    if (!topic || !Number.isInteger(total) || total < 1 || !Number.isInteger(correct) || correct < 0 || correct > total) continue;
    const key = topic.toLocaleLowerCase();
    const item = grouped.get(key) || { topic, total: 0, correct: 0, attempts: 0, missedQuestionCount: 0, missedQuestions: [] };
    item.total += total;
    item.correct += correct;
    item.attempts += 1;

    const missed = Array.isArray(attempt.missedQuestions) ? attempt.missedQuestions : [];
    item.missedQuestionCount += missed.length;
    item.missedQuestions.push(...missed.map((question, index) => {
      const label = String(question).trim();
      // Older AI quiz attempts stored full question text here. Keep summaries compact.
      if (label.length > 72 || /[{};]/.test(label) || label.includes("=>") || label.includes("console.log") || label.includes("function")) {
        return "Q" + (index + 1);
      }
      return label;
    }).filter(Boolean));
    grouped.set(key, item);
  }
  return [...grouped.values()].map((item) => ({
    ...item,
    missedQuestions: [...new Set(item.missedQuestions)],
    accuracy: Math.round(item.correct / item.total * 100)
  })).sort((a, b) => a.accuracy - b.accuracy || b.missedQuestionCount - a.missedQuestionCount);
}
