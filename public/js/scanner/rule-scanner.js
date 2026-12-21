/**
 * QuickQuiz Rule-based Question & Answer Scanner
 * Bóc tách nội dung thô (JSON, JSONL, JS Object tĩnh, Word/Text, Excel) sang chuẩn DEC an toàn (0 eval / new Function).
 */

export function isQuestionAnswered(q) {
  return Array.isArray(q?.a) && q.a.some((opt) => Boolean(opt?.correct));
}

export function countMissingAnswers(questions) {
  if (!Array.isArray(questions)) return 0;
  return questions.reduce((acc, q) => acc + (isQuestionAnswered(q) ? 0 : 1), 0);
}

export function scanQuestionsFromText(inputText) {
  const text = (inputText || '').trim();
  if (!text) {
    return { hasStructure: false, questions: [], missingAnswerCount: 0, message: 'Văn bản trống.' };
  }

  // 1. Thử parse trực tiếp nếu là JSON, JSONL hoặc mảng JS Objects tĩnh (không dùng eval/Function)
  const directParsed = tryParseStructuredItems(text);
  if (directParsed && directParsed.length > 0) {
    const questions = normalizeDecQuestions(directParsed);
    if (questions.length > 0) {
      return {
        hasStructure: true,
        questions,
        missingAnswerCount: countMissingAnswers(questions),
        source: 'json'
      };
    }
  }

  // 2. Thử phân tích dạng đề thi quy chuẩn (Câu 1: ... / A. B. C. D. / Đáp án hoặc Bảng đáp án cuối đề)
  const examQuestions = parseExamStyleText(text);
  if (examQuestions && examQuestions.length > 0) {
    const questions = normalizeDecQuestions(examQuestions);
    return {
      hasStructure: true,
      questions,
      missingAnswerCount: countMissingAnswers(questions),
      source: 'exam-pattern'
    };
  }

  return {
    hasStructure: false,
    questions: [],
    missingAnswerCount: 0,
    message: 'Không phát hiện cấu trúc câu hỏi trắc nghiệm rõ ràng.'
  };
}

function normalizeHeaderCell(val) {
  return String(val ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function classifyHeaderCell(norm) {
  if (!norm) return null;

  if (/^(ma cau|ma|id|stt|so thu tu|muc do|cap do|ma tai lieu|tai lieu|chu de|nhom)$/.test(norm)) {
    return null;
  }

  const optMatch = norm.match(/^(?:phuong an|dap an|lua chon|option|choice|pa|opt)?\s*([a-f])$/);
  if (optMatch) {
    return { type: 'option', letter: optMatch[1].toUpperCase() };
  }

  if (/(?:cau hoi|noi dung cau hoi|noi dung|de bai|question|prompt)/.test(norm) && !/ma cau/.test(norm)) {
    return { type: 'question' };
  }

  if (
    /^(?:dap an dung|dap an|ket qua|tra loi|correct answer|correct|answer|key|d a|da)$/.test(norm) ||
    /dap an dung|correct answer/.test(norm)
  ) {
    return { type: 'correct' };
  }

  if (
    /^(?:giai thich|huong dan|loi giai|ghi chu|explanation|note|hd)$/.test(norm) ||
    /giai thich|explanation/.test(norm)
  ) {
    return { type: 'explanation' };
  }

  return null;
}

export function detectExcelSchema(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const scanLimit = Math.min(15, rows.length);
  let bestSchema = null;
  let bestScore = -1;

  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length < 3) continue;

    let questionCol = -1;
    let correctCol = -1;
    let explanationCol = -1;
    const optionMap = new Map();

    for (let c = 0; c < row.length; c++) {
      const role = classifyHeaderCell(normalizeHeaderCell(row[c]));
      if (!role) continue;

      if (role.type === 'question' && questionCol === -1) {
        questionCol = c;
      } else if (role.type === 'option' && !optionMap.has(role.letter)) {
        optionMap.set(role.letter, c);
      } else if (role.type === 'correct' && correctCol === -1) {
        correctCol = c;
      } else if (role.type === 'explanation' && explanationCol === -1) {
        explanationCol = c;
      }
    }

    const sortedLetters = Array.from(optionMap.keys()).sort();
    const optionCols = sortedLetters.map((l) => optionMap.get(l));

    if (questionCol !== -1 && optionCols.length >= 2) {
      const score = optionCols.length * 2 + (correctCol !== -1 ? 5 : 0) + (explanationCol !== -1 ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestSchema = {
          headerRowIndex: r,
          dataStartRow: r + 1,
          questionCol,
          optionCols,
          correctCol,
          explanationCol
        };
      }
    }
  }

  return bestSchema;
}

function resolveCorrectIndex(correctRaw, optTexts) {
  const raw = String(correctRaw ?? '').trim();
  if (!raw) return -1;

  const upper = raw.toUpperCase();
  const letterMatch = upper.match(/^(?:ĐÁP ÁN|DAP AN|PHƯƠNG ÁN|PHUONG AN|CÂU|CAU|KEY|OPTION)?\s*[:.]?\s*([A-F])(?:[.)\]:\s]|$)/i);
  if (letterMatch) {
    const idx = letterMatch[1].charCodeAt(0) - 65;
    if (idx >= 0 && idx < optTexts.length) return idx;
  }

  if (/^[1-6]$/.test(upper)) {
    const idx = Number(upper) - 1;
    if (idx >= 0 && idx < optTexts.length) return idx;
  }

  const exactIdx = optTexts.findIndex((opt) => opt.toUpperCase() === upper);
  if (exactIdx !== -1) return exactIdx;

  return -1;
}

export function extractQuestionsBySchema(rows, schema) {
  if (!Array.isArray(rows) || !schema) {
    return { hasStructure: false, questions: [], skippedCount: 0, totalDataRows: 0, missingAnswerCount: 0 };
  }

  const { questionCol, optionCols, correctCol = -1, explanationCol = -1, dataStartRow = 0 } = schema;
  if (questionCol < 0 || !Array.isArray(optionCols) || optionCols.length < 2) {
    return { hasStructure: false, questions: [], skippedCount: 0, totalDataRows: 0, missingAnswerCount: 0 };
  }

  const questions = [];
  let skippedCount = 0;
  let totalDataRows = 0;

  for (let i = Math.max(0, dataStartRow); i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;

    const hasAnyContent = row.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasAnyContent) continue;

    totalDataRows++;

    const qText = String(row[questionCol] ?? '').trim();
    const optTexts = optionCols
      .map((colIdx) => String(row[colIdx] ?? '').trim())
      .filter(Boolean);

    if (!qText || optTexts.length < 2) {
      skippedCount++;
      continue;
    }

    if (correctCol < 0) {
      skippedCount++;
      continue;
    }

    const correctIndex = resolveCorrectIndex(row[correctCol], optTexts);
    if (correctIndex === -1) {
      skippedCount++;
      continue;
    }

    const explanationText = explanationCol >= 0 ? String(row[explanationCol] ?? '').trim() : '';
    const options = optTexts.map((opt, idx) => ({
      text: opt,
      correct: idx === correctIndex ? true : undefined,
      explanation: idx === correctIndex ? explanationText : ''
    }));

    questions.push({ q: qText, a: options });
  }

  const normalized = normalizeDecQuestions(questions);
  return {
    hasStructure: normalized.length > 0,
    questions: normalized,
    missingAnswerCount: countMissingAnswers(normalized),
    skippedCount,
    totalDataRows,
    schema,
    source: 'excel'
  };
}

function isLikelyTabularData(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  let multiColRows = 0;
  const limit = Math.min(12, rows.length);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;
    const nonEmpty = row.filter((c) => String(c ?? '').trim() !== '').length;
    if (nonEmpty >= 3) multiColRows++;
  }
  return multiColRows >= 2;
}

export function scanQuestionsFromExcelRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { hasStructure: false, questions: [], skippedCount: 0, totalDataRows: 0, needsLlmMapping: false };
  }

  const schema = detectExcelSchema(rows);
  if (schema) {
    const result = extractQuestionsBySchema(rows, schema);
    if (result.hasStructure) {
      return { ...result, needsLlmMapping: false };
    }
  }

  const tabular = isLikelyTabularData(rows);
  return {
    hasStructure: false,
    questions: [],
    skippedCount: 0,
    totalDataRows: rows.length,
    needsLlmMapping: tabular,
    sampleRows: tabular ? rows.slice(0, 10) : []
  };
}

export function scanQuestionsFromExcelSheets(sheets) {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    return { hasStructure: false, questions: [], skippedCount: 0, totalDataRows: 0, needsLlmMapping: false };
  }

  let bestResult = null;
  let bestSheet = null;
  let fallbackTabular = null;

  for (const sheet of sheets) {
    const res = scanQuestionsFromExcelRows(sheet.rows);
    if (res.hasStructure && (!bestResult || res.questions.length > bestResult.questions.length)) {
      bestResult = res;
      bestSheet = sheet;
    } else if (!bestResult && res.needsLlmMapping && !fallbackTabular) {
      fallbackTabular = { ...res, sheetName: sheet.name, rows: sheet.rows };
    }
  }

  if (bestResult) {
    return {
      ...bestResult,
      sheetName: bestSheet.name,
      rows: bestSheet.rows
    };
  }

  return fallbackTabular || {
    hasStructure: false,
    questions: [],
    skippedCount: 0,
    totalDataRows: 0,
    needsLlmMapping: false
  };
}

function isQuestionLikeObject(item) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    (item.q || item.question) &&
    (Array.isArray(item.a) || Array.isArray(item.options))
  );
}

/**
 * Chuyển chuỗi JS Object tĩnh (nháy đơn, key không ngoặc kép, dấu phẩy cuối) sang JSON hợp lệ mà không dùng eval/Function.
 */
function convertRelaxedJsToJson(source) {
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    // Bỏ qua comment dòng // và /* */
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Chuỗi nháy kép chuẩn
    if (ch === '"') {
      out += '"';
      i++;
      while (i < len) {
        const c = source[i];
        if (c === '\\') {
          out += c + (source[i + 1] || '');
          i += 2;
          continue;
        }
        if (c === '"') {
          out += '"';
          i++;
          break;
        }
        if (c === '\n' || c === '\r') {
          out += c === '\n' ? '\\n' : '';
          i++;
          continue;
        }
        out += c;
        i++;
      }
      continue;
    }

    // Chuỗi nháy đơn -> chuyển sang nháy kép JSON
    if (ch === "'") {
      out += '"';
      i++;
      while (i < len) {
        const c = source[i];
        if (c === '\\') {
          const next = source[i + 1] || '';
          if (next === "'") {
            out += "'";
          } else {
            out += '\\' + next;
          }
          i += 2;
          continue;
        }
        if (c === "'") {
          out += '"';
          i++;
          break;
        }
        if (c === '"') {
          out += '\\"';
          i++;
          continue;
        }
        if (c === '\n' || c === '\r') {
          out += c === '\n' ? '\\n' : '';
          i++;
          continue;
        }
        out += c;
        i++;
      }
      continue;
    }

    // Bọc ngoặc kép cho identifier key đứng sau { hoặc ,
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_$]/.test(source[end])) end++;
      const word = source.slice(i, end);

      let lookahead = end;
      while (lookahead < len && /\s/.test(source[lookahead])) lookahead++;

      const prevNonSpace = out.trimEnd().slice(-1);
      if (source[lookahead] === ':' && (prevNonSpace === '{' || prevNonSpace === ',')) {
        out += `"${word}"`;
        i = end;
        continue;
      }

      if (word === 'undefined') {
        out += 'null';
        i = end;
        continue;
      }

      out += word;
      i = end;
      continue;
    }

    out += ch;
    i++;
  }

  // Xóa dấu phẩy thừa trước ] hoặc }
  return out.replace(/,\s*([\]}])/g, '$1');
}

function tryParseStructuredItems(text) {
  let clean = text.trim();
  clean = clean.replace(/^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*/i, '');
  clean = clean.replace(/;\s*$/, '').trim();

  // 1. Thử JSON chuẩn
  try {
    const parsed = JSON.parse(clean);
    if (Array.isArray(parsed) && parsed.some(isQuestionLikeObject)) {
      return parsed;
    }
    if (parsed && Array.isArray(parsed.questions) && parsed.questions.some(isQuestionLikeObject)) {
      return parsed.questions;
    }
    if (isQuestionLikeObject(parsed)) {
      return [parsed];
    }
  } catch {
    // Tiếp tục thử JSONL hoặc JS literal
  }

  // 2. Thử JSONL (mỗi dòng 1 JSON object câu hỏi)
  const nonEmptyLines = clean
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/,$/, ''))
    .filter(Boolean);

  if (nonEmptyLines.length >= 1 && nonEmptyLines.every((l) => l.startsWith('{') && l.endsWith('}'))) {
    try {
      const items = nonEmptyLines.map((l) => JSON.parse(l));
      if (items.some(isQuestionLikeObject)) {
        return items.filter(isQuestionLikeObject);
      }
    } catch {
      // Không phải JSONL thuần
    }
  }

  // 3. Thử chuẩn hóa JS Object literal tĩnh sang JSON (an toàn, không thực thi mã)
  const candidate = clean.startsWith('{') && clean.endsWith('}') ? `[${clean}]` : clean;
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    try {
      const jsonNormalized = convertRelaxedJsToJson(candidate);
      const parsed = JSON.parse(jsonNormalized);
      if (Array.isArray(parsed) && parsed.some(isQuestionLikeObject)) {
        return parsed.filter(isQuestionLikeObject);
      }
    } catch {
      return null;
    }
  }

  return null;
}

function splitInlineOptionSegments(line) {
  // Nhận diện nhiều phương án nằm trên cùng 1 dòng (ví dụ: "A. Pen   B. Book   C. Desk   D. Chair")
  const inlineRegex = /(?:^|\s{2,}|\t)([*]?\[?[A-F]\]?[.:)])\s+/gi;
  const matches = [];
  let match;
  while ((match = inlineRegex.exec(line)) !== null) {
    const markerOffset = match.index + match[0].indexOf(match[1]);
    matches.push({
      marker: match[1],
      start: markerOffset,
      contentStart: match.index + match[0].length
    });
  }

  if (matches.length < 2 || matches[0].start !== 0) {
    return null;
  }

  const letters = matches.map((m) => m.marker.replace(/[^A-Fa-f]/g, '').toUpperCase());
  if (letters[0] !== 'A' || letters[1] !== 'B') {
    return null;
  }

  return matches.map((m, idx) => {
    const end = idx + 1 < matches.length ? matches[idx + 1].start : line.length;
    return `${m.marker} ${line.slice(m.contentStart, end).trim()}`;
  });
}

function extractAnswerKeyPairsFromLine(line) {
  // Nhận diện dòng bảng đáp án như: "1.A 2.B 3.C 4.D" hoặc "1-A, 2-B, 3-C" hoặc "Câu 1: A | Câu 2: C"
  const cleaned = line.replace(/[|;,]+/g, ' ').trim();
  const tokenRegex = /(?:câu|question|q)?\s*(\d{1,3})\s*[-.:)\s]\s*([A-F])\b/gi;
  const pairs = [];
  let m;
  let consumedChars = 0;

  while ((m = tokenRegex.exec(cleaned)) !== null) {
    pairs.push({ num: Number(m[1]), key: m[2].toUpperCase() });
    consumedChars += m[0].length;
  }

  // Để tránh bắt nhầm nội dung câu hỏi bình thường, yêu cầu dòng có >= 2 cặp và phần lớn dòng là cặp đáp án
  if (pairs.length >= 2 && consumedChars >= cleaned.replace(/\s+/g, '').length * 0.65) {
    return pairs;
  }
  return null;
}

function parseExamStyleText(text) {
  const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const expandedLines = [];

  for (const line of rawLines) {
    const splitOpts = splitInlineOptionSegments(line);
    if (splitOpts) {
      expandedLines.push(...splitOpts);
    } else {
      expandedLines.push(line);
    }
  }

  const rawQuestions = [];
  const trailingAnswerKey = new Map();
  let inAnswerKeySection = false;

  const answerSectionHeading = /^(?:bảng\s+đáp\s+án|đáp\s+án\s+đề|answer\s+key|keys?)\s*[:.]?$/i;
  const qStartPattern = /^(?:câu\s*hỏi|câu|question|q|bài)\s*(\d+)[.:)\s]+(.*)$|^(\d+)[.:)]\s+(.*)$/i;
  const optPattern = /^([*]?\[?[A-F]\]?[.:)]|[*][A-F])\s+(.*)$/i;
  const answerPattern = /^(?:đáp\s*án|answer|key|đ\/a|da)\s*[:.-]?\s*([A-F])\b/i;
  const expPattern = /^(?:giải\s*thích|explanation|hd|hướng\s*dẫn|lời\s*giải)\s*[:.-]?\s*(.*)$/i;

  let currentQ = null;

  const flushCurrent = () => {
    if (currentQ && currentQ.options.length >= 2) {
      rawQuestions.push(currentQ);
    }
    currentQ = null;
  };

  for (let i = 0; i < expandedLines.length; i++) {
    const line = expandedLines[i];

    if (answerSectionHeading.test(line)) {
      flushCurrent();
      inAnswerKeySection = true;
      continue;
    }

    const keyPairs = extractAnswerKeyPairsFromLine(line);
    if (keyPairs) {
      flushCurrent();
      for (const pair of keyPairs) {
        trailingAnswerKey.set(pair.num, pair.key);
      }
      continue;
    }

    if (inAnswerKeySection) {
      const singlePair = line.match(/^(?:câu|question|q)?\s*(\d{1,3})\s*[-.:)\s]+\s*([A-F])\b/i);
      if (singlePair) {
        trailingAnswerKey.set(Number(singlePair[1]), singlePair[2].toUpperCase());
        continue;
      }
    }

    const qMatch = line.match(qStartPattern);
    if (qMatch && !optPattern.test(line)) {
      flushCurrent();
      inAnswerKeySection = false;
      const qNum = Number(qMatch[1] || qMatch[3]);
      const qBody = (qMatch[2] ?? qMatch[4] ?? '').trim();
      currentQ = {
        num: qNum,
        q: qBody || `Câu hỏi ${qNum}`,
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
      const rawMarker = optMatch[1].toUpperCase();
      let optText = optMatch[2].trim();
      let isMarkedCorrect = rawMarker.includes('*');

      if (/^\[X\]\s*/i.test(optText)) {
        isMarkedCorrect = true;
        optText = optText.replace(/^\[X\]\s*/i, '').trim();
      } else if (/\(\*\)\s*$/.test(optText)) {
        isMarkedCorrect = true;
        optText = optText.replace(/\(\*\)\s*$/, '').trim();
      }

      const letter = rawMarker.replace(/[^A-F]/g, '');
      currentQ.options.push({
        letter,
        text: optText,
        isMarkedCorrect
      });
      continue;
    }

    if (currentQ) {
      if (currentQ.options.length === 0) {
        currentQ.q += ' ' + line;
      } else if (currentQ.explanation) {
        currentQ.explanation += ' ' + line;
      } else {
        const lastOpt = currentQ.options[currentQ.options.length - 1];
        lastOpt.text += ' ' + line;
      }
    }
  }

  flushCurrent();

  return rawQuestions.map((rawQ, idx) => {
    if (!rawQ.correctKey && trailingAnswerKey.size > 0) {
      const mappedKey = trailingAnswerKey.get(rawQ.num) || trailingAnswerKey.get(idx + 1);
      if (mappedKey) {
        rawQ.correctKey = mappedKey;
      }
    }
    return finalizeQuestion(rawQ);
  });
}

function finalizeQuestion(rawQ) {
  let correctIndex = -1;
  if (rawQ.correctKey) {
    correctIndex = rawQ.options.findIndex((o) => o.letter === rawQ.correctKey);
  }
  if (correctIndex === -1) {
    correctIndex = rawQ.options.findIndex((o) => o.isMarkedCorrect);
  }

  // Không tự động gán ngầm đáp án A khi đề thiếu đáp án để tránh phát đề sai đáp án
  const missingAnswer = correctIndex === -1;

  const options = rawQ.options.map((opt, idx) => {
    const isCorrect = !missingAnswer && idx === correctIndex;
    return {
      text: opt.text.trim(),
      ...(isCorrect ? { correct: true } : {}),
      explanation: isCorrect ? (rawQ.explanation || '').trim() : ''
    };
  });

  return {
    q: rawQ.q.trim(),
    a: options,
    ...(missingAnswer ? { missingAnswer: true } : {})
  };
}

export function normalizeDecQuestions(questions) {
  if (!Array.isArray(questions)) return [];

  const normalized = [];

  for (const item of questions) {
    if (!item || typeof item !== 'object') continue;
    const qText = String(item.q ?? item.question ?? '').trim();
    const rawOpts = Array.isArray(item.a)
      ? item.a
      : (Array.isArray(item.options) ? item.options : []);

    const options = rawOpts
      .map((opt) => {
        if (typeof opt === 'string') {
          return { text: opt.trim(), correct: false, explanation: '' };
        }
        return {
          text: String(opt?.text ?? '').trim(),
          correct: Boolean(opt?.correct),
          explanation: String(opt?.explanation ?? '').trim()
        };
      })
      .filter((opt) => opt.text.length > 0);

    if (!qText || options.length < 2) continue;

    let firstCorrectIdx = options.findIndex((opt) => opt.correct);
    if (firstCorrectIdx === -1 && (item.correct !== undefined || item.answer !== undefined)) {
      firstCorrectIdx = resolveCorrectIndex(
        item.correct ?? item.answer,
        options.map((o) => o.text)
      );
    }

    const missingAnswer = firstCorrectIdx === -1;
    const cleanOptions = options.map((opt, idx) => ({
      text: opt.text,
      ...(!missingAnswer && idx === firstCorrectIdx ? { correct: true } : {}),
      explanation: opt.explanation
    }));

    normalized.push({
      q: qText,
      a: cleanOptions,
      ...(missingAnswer ? { missingAnswer: true } : {})
    });
  }

  return normalized;
}
