/**
 * QuickQuiz QQTemp Builder
 * Đóng gói câu hỏi chuẩn DEC vào template QQTemp.html độc lập (dùng chung cho Browser & Edge Worker)
 */

let cachedQQTempHtml = null;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeForInlineScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderQuizTemplateHtml(template, title, questions, options = {}) {
  if (typeof template !== 'string' || !template.trim()) {
    throw new Error('Nội dung template QQTemp.html trống hoặc không hợp lệ.');
  }

  const safeQuestions = Array.isArray(questions) ? questions : [];
  const quizTitle = String(title || 'Bài tập trắc nghiệm DEC').trim();
  const safeTitle = escapeHtml(quizTitle);
  const questionCount = safeQuestions.length;
  const timeLimitMinutes = Math.max(0, Math.min(999, Math.round(Number(options.timeLimitMinutes) || 0)));
  const freshSession = Boolean(options.freshSession);
  const questionBankJson = serializeForInlineScript(safeQuestions);

  const bankRegex = /\b(?:const|let|var)\s+fullQuestionBank\s*=\s*\[[\s\S]*?\];/;
  if (!bankRegex.test(template)) {
    throw new Error('Template QQTemp thiếu placeholder fullQuestionBank.');
  }

  let output = template;
  output = output.replace(/\$\{LESSONTITLE\}/g, () => safeTitle);
  output = output.replace(/<title>.*?<\/title>/i, () => `<title>${safeTitle} - DEC Quiz</title>`);
  output = output.replace(bankRegex, () => `let fullQuestionBank = ${questionBankJson};`);
  output = output.replace(
    /\bconst\s+DEFAULT_QUESTION_COUNT\s*=\s*\d+\s*;/,
    () => `const DEFAULT_QUESTION_COUNT = ${Math.max(1, questionCount)};`
  );
  output = output.replace(
    /\bconst\s+QUIZ_TIME_LIMIT_MINUTES\s*=\s*\d+\s*;/,
    () => `const QUIZ_TIME_LIMIT_MINUTES = ${timeLimitMinutes};`
  );
  output = output.replace(
    /\bconst\s+FRESH_QUIZ_SESSION\s*=\s*(?:true|false)\s*;/,
    () => `const FRESH_QUIZ_SESSION = ${freshSession};`
  );
  output = output.replace(
    /\bconst\s+TOTAL_QUESTIONS\s*=\s*\d+\s*;/,
    () => `const TOTAL_QUESTIONS = ${questionCount};`
  );
  output = output.replace(/__TOTAL_QUESTIONS__/g, () => String(questionCount));

  return output;
}

export async function buildStandaloneQuizHtml(title, questions, options = {}) {
  if (!cachedQQTempHtml) {
    const res = await fetch('./templates/QQTemp.html');
    if (!res.ok) {
      throw new Error('Không thể tải template QQTemp.html');
    }
    cachedQQTempHtml = await res.text();
  }

  return renderQuizTemplateHtml(cachedQQTempHtml, title, questions, options);
}
