/**
 * QuickQuiz QTemp Builder
 * Đóng gói câu hỏi chuẩn DEC vào template QTemp.html độc lập
 */

export async function buildStandaloneQuizHtml(title, questions) {
  // Tải template QTemp gốc
  const res = await fetch('/templates/QTemp.html', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Không thể tải template QTemp.html');
  }
  const template = await res.text();

  const quizTitle = (title || 'Bài tập trắc nghiệm DEC').trim();
  const questionCount = questions.length;
  const questionBankJson = JSON.stringify(questions, null, 2);

  let output = template;

  // Thay thế tiêu đề bài học
  output = output.replace(/\$\{LESSONTITLE\}/g, escapeHtml(quizTitle));
  output = output.replace(/<title>.*?<\/title>/i, `<title>${escapeHtml(quizTitle)} - DEC Quiz<\/title>`);

  // Thay thế fullQuestionBank
  const bankRegex = /\b(?:const|let|var)\s+fullQuestionBank\s*=\s*\[[\s\S]*?\];/;
  if (!bankRegex.test(output)) {
    throw new Error('Template QTemp thiếu placeholder fullQuestionBank.');
  }
  output = output.replace(bankRegex, `let fullQuestionBank = ${questionBankJson};`);

  // Cập nhật TOTAL_QUESTIONS
  output = output.replace(/\bconst\s+TOTAL_QUESTIONS\s*=\s*\d+\s*;/, `const TOTAL_QUESTIONS = ${questionCount};`);
  output = output.replace(/__TOTAL_QUESTIONS__/g, String(questionCount));

  return output;
}

function escapeHtml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
