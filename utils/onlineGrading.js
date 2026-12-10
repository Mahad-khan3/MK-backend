const { gradeFor, round } = require('./academicGrades');

function evaluateOnlineAttempt(test, submittedAnswers = []) {
  const questions = new Map((test.questions || []).map((question) => [String(question._id), question]));
  const answers = [];
  let obtainedMarks = 0;
  let correctAnswers = 0;
  let attemptedQuestions = 0;
  let manualExcluded = 0;

  submittedAnswers.forEach((answer) => {
    const question = questions.get(String(answer?.question));
    if (!question) return;
    if (question.type !== 'mcq' || Number(question.correctOption) < 0) {
      manualExcluded += 1;
      answers.push({
        question: question._id,
        prompt: question.prompt,
        type: question.type,
        selectedOption: -1,
        correctOption: -1,
        isCorrect: false,
        marksAwarded: 0,
      });
      return;
    }
    const selected = Number.isInteger(Number(answer.selectedOption)) ? Number(answer.selectedOption) : -1;
    const correctOption = Number(question.correctOption);
    const isCorrect = selected >= 0 && selected === correctOption;
    const marksAwarded = isCorrect ? Number(question.marks) || 0 : 0;
    if (selected >= 0) attemptedQuestions += 1;
    if (isCorrect) correctAnswers += 1;
    obtainedMarks += marksAwarded;
    answers.push({
      question: question._id,
      prompt: question.prompt,
      type: 'mcq',
      selectedOption: selected,
      correctOption,
      isCorrect,
      marksAwarded,
    });
  });

  const totalMarks = Number(test.totalMarks) || 0;
  const percentage = totalMarks ? round((obtainedMarks / totalMarks) * 100) : 0;
  const passingMarks = Number(test.passingMarks) || 0;
  return {
    answers,
    obtainedMarks: round(obtainedMarks),
    totalMarks,
    percentage,
    grade: gradeFor(percentage),
    status: obtainedMarks >= passingMarks ? 'Pass' : 'Fail',
    correctAnswers,
    attemptedQuestions,
    manualExcluded,
  };
}

function sanitizeQuestions(test) {
  return (test.questions || []).map((question) => ({
    _id: question._id,
    type: question.type,
    prompt: question.prompt,
    options: question.type === 'mcq' ? (question.options || []) : [],
    marks: question.marks,
  }));
}

module.exports = { evaluateOnlineAttempt, sanitizeQuestions };
