export function gradeQuiz(questions = [], selections = {}) {
  const validQuestions = Array.isArray(questions) ? questions : [];
  const results = validQuestions.map((question, index) => {
    const selected = selections?.[question.id];
    const answered = typeof selected === "number" && Number.isInteger(selected) && selected >= 0 && selected < 4;
    const correct = answered && selected === Number(question.correctIndex);
    return {
      id: question.id || "q" + (index + 1),
      label: "Q" + (index + 1),
      question: question.question || "Question " + (index + 1),
      answered,
      selected: answered ? selected : null,
      correct: Boolean(correct)
    };
  });
  const correct = results.filter((item) => item.correct).length;
  return {
    total: results.length,
    correct,
    accuracy: results.length ? Math.round(correct / results.length * 100) : 0,
    missedQuestions: results.filter((item) => !item.correct).map((item) => item.question),
    results
  };
}
