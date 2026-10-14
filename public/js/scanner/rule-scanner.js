/**
 * QuickQuiz Rule-based Question & Answer Scanner
 * Bóc tách nội dung thô sang định dạng JSON chuẩn DEC:
 * [
 *   {
 *     q: "...",
 *     a: [
 *       { text: "...", correct: true, explanation: "..." },
 *       { text: "...", explanation: "..." }
 *     ]
 *   }
 * ]
 */

export function scanQuestionsFromText(inputText) {
  const text = (inputText || '').trim();
  if (!text) {
    return { hasStructure: false, questions: [], message: 'Văn bản trống.' };
  }

  // 1. Thử parse trực tiếp nếu là mảng JSON hoặc JS Objects
  const directParsed = tryParseJsonOrJsItems(text);
  if (directParsed && directParsed.length > 0) {
    return {
      hasStructure: true,
      questions: normalizeDecQuestions(directParsed),
      source: 'json'
    };
  }

  // 2. Thử phân tích dạng đề thi quy chuẩn (Câu 1: ... / A. ... B. ... / Đáp án: ...)
  const examQuestions = parseExamStyleText(text);
  if (examQuestions && examQuestions.length > 0) {
    return {
      hasStructure: true,
      questions: normalizeDecQuestions(examQuestions),
      source: 'exam-pattern'
    };
  }

  // Không nhận diện được cấu trúc câu hỏi rõ ràng
  return {
    hasStructure: false,
    questions: [],
    message: 'Không phát hiện cấu trúc câu hỏi trắc nghiệm rõ ràng.'
  };
}

export function scanQuestionsFromExcelRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { hasStructure: false, questions: [] };
  }

  const questions = [];
  // Bỏ qua dòng tiêu đề nếu có
  const startIndex = (typeof rows[0][0] === 'string' && /câu|question|q/i.test(rows[0][0])) ? 1 : 0;

  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 3) continue;

    const qText = String(row[0] || '').trim();
    if (!qText) continue;

    // Giả định: Cột 0: Câu hỏi, Cột 1-4: Đáp án A, B, C, D, Cột 5: Đáp án đúng, Cột 6: Giải thích
    const options = [];
    const optTexts = [row[1], row[2], row[3], row[4]].filter(Boolean).map(v => String(v).trim());
    if (optTexts.length < 2) continue;

    const correctCol = String(row[5] || '').trim().toUpperCase();
    const explanationCol = String(row[6] || '').trim();

    let correctIndex = -1;
    if (correctCol === 'A' || correctCol === '1') correctIndex = 0;
    else if (correctCol === 'B' || correctCol === '2') correctIndex = 1;
    else if (correctCol === 'C' || correctCol === '3') correctIndex = 2;
    else if (correctCol === 'D' || correctCol === '4') correctIndex = 3;
    else {
      // Tìm theo nội dung trùng khớp
      correctIndex = optTexts.findIndex(opt => opt.toUpperCase() === correctCol);
    }
    if (correctIndex === -1) correctIndex = 0; // Mặc định đáp án 1 nếu không chỉ định rõ

    optTexts.forEach((opt, idx) => {
      const isCorrect = idx === correctIndex;
      options.push({
        text: opt,
        correct: isCorrect ? true : undefined,
        explanation: isCorrect 
          ? (explanationCol || 'Chính xác! Đáp án đúng.')
          : 'Sai rồi. Hãy xem lại kiến thức.'
      });
    });

    questions.push({ q: qText, a: options });
  }

  return {
    hasStructure: questions.length > 0,
    questions: normalizeDecQuestions(questions),
    source: 'excel'
  };
}

function tryParseJsonOrJsItems(text) {
  try {
    let clean = text.trim();
    // Bỏ tiền tố const fullQuestionBank = ...
    clean = clean.replace(/^(?:const|let|var)\s+fullQuestionBank\s*=\s*/i, '');
    clean = clean.replace(/;\s*$/, '');
    
    // Nếu bọc trong mảng [...]
    if (clean.startsWith('[') && clean.endsWith(']')) {
      // Thử JSON.parse chuẩn
      try {
        const parsed = JSON.parse(clean);
        if (Array.isArray(parsed) && parsed.some(item => item.q && item.a)) {
          return parsed;
        }
      } catch {}

      // Thử dùng Function parse dạng JS Object an toàn
      try {
        const fn = new Function(`return (${clean})`);
        const evaluated = fn();
        if (Array.isArray(evaluated) && evaluated.some(item => item.q && item.a)) {
          return evaluated;
        }
      } catch {}
    }

    // Trường hợp danh sách các object ngăn cách bởi dấu phẩy
    if (clean.startsWith('{') && clean.endsWith('}')) {
      try {
        const wrapped = `[${clean}]`;
        const fn = new Function(`return (${wrapped})`);
        const evaluated = fn();
        if (Array.isArray(evaluated) && evaluated.some(item => item.q && item.a)) {
          return evaluated;
        }
      } catch {}
    }
  } catch {}
  return null;
}

function parseExamStyleText(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const questions = [];

  // Mẫu bắt đầu câu hỏi: "Câu 1:", "Question 1.", "1.", "1)"
  const qStartPattern = /^(?:câu|question|q|bài)?\s*(\d+)[.:)]\s*(.*)$/i;
  // Mẫu phương án: "A.", "A)", "A:", "[A]", "*A."
  const optPattern = /^([*]?\[?[A-D]\]?[.:)]?)\s+(.*)$/i;
  // Mẫu đáp án: "Đáp án: A", "Key: A", "Đ/A: A"
  const answerPattern = /^(?:đáp án|answer|key|đ\/a|da)\s*[:.]?\s*([A-D])/i;
  // Mẫu giải thích: "Giải thích:", "Explanation:", "HD:"
  const expPattern = /^(?:giải thích|explanation|hd|lời giải)\s*[:.]?\s*(.*)$/i;

  let currentQ = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const qMatch = line.match(qStartPattern);
    if (qMatch && !line.match(optPattern)) {
      if (currentQ && currentQ.options.length >= 2) {
        questions.push(finalizeQuestion(currentQ));
      }
      currentQ = {
        q: qMatch[2] || `Câu hỏi ${qMatch[1]}`,
        options: [],
        correctKey: null,
        explanation: ''
      };
      continue;
    }

    const ansMatch = line.match(answerPattern);
    if (ansMatch && currentQ) {
      currentQ.correctKey = ansMatch[1].toUpperCase();
      continue;
    }

    const expMatch = line.match(expPattern);
    if (expMatch && currentQ) {
      currentQ.explanation = expMatch[1] || '';
      continue;
    }

    const optMatch = line.match(optPattern);
    if (optMatch && currentQ) {
      const marker = optMatch[1].toUpperCase();
      const optText = optMatch[2];
      const isMarkedCorrect = marker.includes('*') || marker.includes('[X]');
      const letter = marker.replace(/[^A-D]/g, '');

      currentQ.options.push({
        letter,
        text: optText,
        isMarkedCorrect
      });
      continue;
    }

    // Nếu không khớp pattern nào, có thể là dòng nối tiếp của câu hỏi hoặc phương án trước
    if (currentQ) {
      if (currentQ.options.length === 0) {
        currentQ.q += ' ' + line;
      } else {
        const lastOpt = currentQ.options[currentQ.options.length - 1];
        lastOpt.text += ' ' + line;
      }
    }
  }

  if (currentQ && currentQ.options.length >= 2) {
    questions.push(finalizeQuestion(currentQ));
  }

  return questions;
}

function finalizeQuestion(rawQ) {
  let correctIndex = -1;
  if (rawQ.correctKey) {
    correctIndex = rawQ.options.findIndex(o => o.letter === rawQ.correctKey);
  }
  if (correctIndex === -1) {
    correctIndex = rawQ.options.findIndex(o => o.isMarkedCorrect);
  }
  if (correctIndex === -1) {
    correctIndex = 0; // Mặc định đáp án A nếu không có chỉ định
  }

  const options = rawQ.options.map((opt, idx) => {
    const isCorrect = idx === correctIndex;
    return {
      text: opt.text.trim(),
      correct: isCorrect ? true : undefined,
      explanation: isCorrect 
        ? (rawQ.explanation || 'Chính xác! Đáp án đúng.')
        : 'Sai rồi. Hãy xem lại kiến thức.'
    };
  });

  return {
    q: rawQ.q.trim(),
    a: options
  };
}

function normalizeDecQuestions(questions) {
  return questions.map(q => {
    const options = (q.a || []).map(opt => ({
      text: String(opt.text || '').trim(),
      correct: opt.correct ? true : undefined,
      explanation: String(opt.explanation || '').trim() || (opt.correct ? 'Chính xác!' : 'Chưa đúng.')
    }));

    // Đảm bảo có đúng 1 correct: true
    const hasCorrect = options.some(opt => opt.correct);
    if (!hasCorrect && options.length > 0) {
      options[0].correct = true;
    }

    return {
      q: String(q.q || '').trim(),
      a: options
    };
  });
}
