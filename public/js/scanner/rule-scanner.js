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
    const rawSlotTexts = optionCols.map((colIdx) => String(row[colIdx] ?? '').trim());
    const nonEmptyEntries = rawSlotTexts
      .map((text, slotIdx) => ({ text, slotIdx }))
      .filter((entry) => entry.text.length > 0);

    if (!qText || nonEmptyEntries.length < 2) {
      skippedCount++;
      continue;
    }

    let correctEntryIdx = -1;
    if (correctCol >= 0) {
      const rawCorrectSlot = resolveCorrectIndex(row[correctCol], rawSlotTexts);
      correctEntryIdx = rawCorrectSlot !== -1
        ? nonEmptyEntries.findIndex((entry) => entry.slotIdx === rawCorrectSlot)
        : -1;
      if (correctEntryIdx === -1) {
        skippedCount++;
        continue;
      }
    }

    const explanationText = explanationCol >= 0 ? String(row[explanationCol] ?? '').trim() : '';
    const options = nonEmptyEntries.map((entry, idx) => ({
      text: entry.text,
      ...(correctEntryIdx !== -1 && idx === correctEntryIdx ? { correct: true } : {}),
      explanation: correctEntryIdx !== -1 && idx === correctEntryIdx ? explanationText : ''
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

function stripFormattingMarks(text) {
  return String(text ?? '').replace(/\[\[\/?MARK\]\]/g, '');
}

function detectOptionEmphasisLevel(rawLine, optBodyPlain) {
  if (!rawLine || !rawLine.includes('[[MARK]]')) return 0;
  // Tách phần thân phương án sau ký tự A./B./C./D. để phân biệt in đậm chữ cái với in đậm nội dung
  const afterLetter = rawLine.replace(/^(?:\[\[MARK\]\])?[*]?\[?[A-F]\]?[.:)](?:\[\[\/MARK\]\])?\s*/i, '');
  if (afterLetter.includes('[[MARK]]') || (optBodyPlain && rawLine.includes(`[[MARK]]${optBodyPlain}`))) {
    return 2;
  }
  return 1;
}

const ABBREV_BEFORE_MARKER_RE = /\b(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|u\.s)\.\s+$/i;

function extractMarkerLetter(marker) {
  return stripFormattingMarks(marker).replace(/[^A-Fa-f]/g, '').toUpperCase();
}

function collectInlineOptionMatches(line, separatorRegexSource) {
  const inlineRegex = new RegExp(
    `(?:^|${separatorRegexSource})((?:\\[\\[MARK\\]\\])?[*]?\\[?[A-F]\\]?[.:)](?:\\[\\[\\/MARK\\]\\])?)\\s+`,
    'gi'
  );
  const matches = [];
  let match;
  while ((match = inlineRegex.exec(line)) !== null) {
    const markerOffset = match.index + match[0].indexOf(match[1]);
    matches.push({
      marker: match[1],
      letter: extractMarkerLetter(match[1]),
      start: markerOffset,
      contentStart: match.index + match[0].length
    });
  }
  return matches;
}

function buildSequentialOptionSegments(line, matches, strictSpacing) {
  if (matches.length < 2 || matches[0].start !== 0) {
    return null;
  }

  const firstLetter = matches[0].letter;
  if (!['A', 'C', 'E'].includes(firstLetter)) {
    return null;
  }

  const chosen = [matches[0]];
  for (let i = 1; i < matches.length; i++) {
    const candidate = matches[i];
    const prev = chosen[chosen.length - 1];
    if (candidate.letter.charCodeAt(0) !== prev.letter.charCodeAt(0) + 1) {
      continue;
    }
    if (!strictSpacing) {
      const beforeMarker = line.slice(prev.contentStart, candidate.start);
      if (!beforeMarker.trim() || ABBREV_BEFORE_MARKER_RE.test(beforeMarker)) {
        continue;
      }
    }
    chosen.push(candidate);
  }

  if (chosen.length < 2) {
    return null;
  }

  return chosen.map((m, idx) => {
    const end = idx + 1 < chosen.length ? chosen[idx + 1].start : line.length;
    return `${m.marker} ${line.slice(m.contentStart, end).trim()}`;
  });
}

function splitInlineOptionSegments(line) {
  // Ưu tiên 1: Nhiều phương án cách nhau bằng tab hoặc >= 2 khoảng trắng (độ tin cậy cao nhất)
  const strictMatches = collectInlineOptionMatches(line, '\\s{2,}|\\t');
  const strictSegments = buildSequentialOptionSegments(line, strictMatches, true);
  if (strictSegments) {
    return strictSegments;
  }

  // Ưu tiên 2 (Fallback): Dữ liệu bị mất tab/khoảng trắng (chỉ còn 1 dấu cách) nhưng vẫn có chuỗi A/B/C/D tuần tự
  const looseMatches = collectInlineOptionMatches(line, '\\s+');
  return buildSequentialOptionSegments(line, looseMatches, false);
}

function expandExamLine(line) {
  const plain = stripFormattingMarks(line).trim();
  const qHeaderMatch = plain.match(
    /^(?:(?:câu\s*hỏi|câu|question|q|bài)\s*(\d+)[.:)\s]+|(\d+)[.:)]\s*(?!\d))(.*)$/i
  );

  if (qHeaderMatch) {
    const qNum = qHeaderMatch[1] || qHeaderMatch[2];
    const restPlain = (qHeaderMatch[3] || '').trim();
    if (restPlain) {
      // Tìm phần rest trong chuỗi gốc (bảo toàn [[MARK]])
      const restIdx = line.indexOf(restPlain);
      const rawRest = restIdx !== -1 ? line.slice(restIdx).trim() : restPlain;

      // Trường hợp "36. A. into B. on C. at D. from" hoặc "13.A. tourist B. puppet..."
      const directSplit = splitInlineOptionSegments(rawRest);
      if (directSplit) {
        return [`${qNum}.`, ...directSplit];
      }

      // Trường hợp "36. Choose the best answer: A. into B. on..."
      const inlineStartMatch = rawRest.match(/\s+((?:\[\[MARK\]\])?[*]?\[?A\]?[.:)](?:\[\[\/MARK\]\])?\s+)/i);
      if (inlineStartMatch && inlineStartMatch.index !== undefined) {
        const stemPart = rawRest.slice(0, inlineStartMatch.index).trim();
        const optsPart = rawRest.slice(inlineStartMatch.index).trim();
        const tailSplit = splitInlineOptionSegments(optsPart);
        if (stemPart && tailSplit) {
          return [`${qNum}. ${stemPart}`, ...tailSplit];
        }
      }
    }
  }

  return splitInlineOptionSegments(line) || [line];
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
    expandedLines.push(...expandExamLine(line));
  }

  const rawQuestions = [];
  const trailingAnswerKey = new Map();
  let inAnswerKeySection = false;

  const answerSectionHeading = /^(?:bảng\s+đáp\s+án|đáp\s+án\s+đề|answer\s+key|keys?)\s*[:.]?$/i;
  const examSectionHeading = /^(?:(?:I|II|III|IV|V|VI|VII|VIII|IX|X)[.:)]\s+[A-ZÀ-Ỹ]|(?:part|section|task|phần)\s+[A-Z0-9IVX]+(?:[.:)\s]|$))/;
  const qStartPattern = /^(?:câu\s*hỏi|câu|question|q|bài)\s*(\d+)[.:)\s]+(.*)$|^(\d+)[.:)]\s*(?!\d)(.*)$/i;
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
    const rawLine = expandedLines[i];
    const line = stripFormattingMarks(rawLine).trim();
    if (!line) continue;

    if (answerSectionHeading.test(line)) {
      flushCurrent();
      inAnswerKeySection = true;
      continue;
    }

    if (examSectionHeading.test(line) || /\(\s*\d+(?:[.,]\d+)?\s*(?:points?|pts?|điểm)\s*\)\s*$/i.test(line)) {
      flushCurrent();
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
    const isBareNumberMatch = Boolean(qMatch && !qMatch[1] && qMatch[3]);
    const candidateNum = qMatch ? Number(qMatch[1] || qMatch[3]) : -1;
    const isUnlikelyBareSplit = Boolean(
      isBareNumberMatch &&
      currentQ &&
      (currentQ.options.length === 0 || Boolean(currentQ.explanation)) &&
      candidateNum !== currentQ.num + 1
    );

    if (qMatch && !optPattern.test(line) && !isUnlikelyBareSplit) {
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
      const prevLetter = currentQ.options.length > 0
        ? currentQ.options[currentQ.options.length - 1].letter
        : '';
      // Nếu đã có đáp án (vd D.) mà gặp lại A./B. (thường là tiêu đề phần mới như "B. Choose..." hoặc "A. Rewrite...") -> kết thúc câu hiện tại
      if (prevLetter && letter.charCodeAt(0) <= prevLetter.charCodeAt(0)) {
        flushCurrent();
        continue;
      }
      currentQ.options.push({
        letter,
        text: optText,
        isMarkedCorrect,
        emphasisLevel: detectOptionEmphasisLevel(rawLine, optText)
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
        if (rawLine.includes('[[MARK]]')) {
          lastOpt.emphasisLevel = Math.max(lastOpt.emphasisLevel || 0, 2);
        }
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
  let multipleCorrect = false;
  if (rawQ.correctKey) {
    correctIndex = rawQ.options.findIndex((o) => o.letter === rawQ.correctKey);
  }
  if (correctIndex === -1) {
    const markedCount = rawQ.options.filter((o) => o.isMarkedCorrect).length;
    multipleCorrect = markedCount > 1;
    correctIndex = rawQ.options.findIndex((o) => o.isMarkedCorrect);
  }
  if (correctIndex === -1) {
    // Nếu chỉ duy nhất 1 phương án được in đậm/gạch chân ở phần nội dung (hoặc chữ cái), dùng làm đáp án đúng
    const bodyEmphIndexes = rawQ.options.reduce((acc, o, idx) => (o.emphasisLevel === 2 ? [...acc, idx] : acc), []);
    if (bodyEmphIndexes.length === 1) {
      correctIndex = bodyEmphIndexes[0];
    } else if (bodyEmphIndexes.length === 0) {
      const anyEmphIndexes = rawQ.options.reduce((acc, o, idx) => (o.emphasisLevel >= 1 ? [...acc, idx] : acc), []);
      if (anyEmphIndexes.length === 1) {
        correctIndex = anyEmphIndexes[0];
      }
    }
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
    ...(missingAnswer ? { missingAnswer: true } : {}),
    ...(multipleCorrect ? { multipleCorrect: true } : {})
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

    const correctCount = options.filter((opt) => opt.correct).length;
    let firstCorrectIdx = options.findIndex((opt) => opt.correct);
    if (firstCorrectIdx === -1 && (item.correct !== undefined || item.answer !== undefined)) {
      firstCorrectIdx = resolveCorrectIndex(
        item.correct ?? item.answer,
        options.map((o) => o.text)
      );
    }

    const missingAnswer = firstCorrectIdx === -1;
    const multipleCorrect = Boolean(item.multipleCorrect) || correctCount > 1;
    const cleanOptions = options.map((opt, idx) => ({
      text: opt.text,
      ...(!missingAnswer && idx === firstCorrectIdx ? { correct: true } : {}),
      explanation: opt.explanation
    }));

    normalized.push({
      q: qText,
      a: cleanOptions,
      ...(missingAnswer ? { missingAnswer: true } : {}),
      ...(multipleCorrect ? { multipleCorrect: true } : {})
    });
  }

  return normalized;
}

const SHUFFLE_SENSITIVE_PATTERN = /\b(?:ca\s+[a-f]\s*(?:,|va|&)\s*[a-f]|[a-f]\s*(?:,|va|&)\s*[a-f]\s+deu\s+(?:dung|sai)|tat\s+ca\s+(?:cac\s+)?(?:phuong\s+an|dap\s+an|lua\s+chon)?\s*tren|tat\s+ca\s+deu\s+(?:dung|sai)|both\s+[a-f]\s+(?:and|&)\s+[a-f]|all\s+of\s+the\s+above|none\s+of\s+the\s+above)\b/;
const MERGED_OPTION_HINT_RE = /\s+[B-F][.:)]\s+\S/;
const PLACEHOLDER_QUESTION_RE = /^Câu hỏi \d+$/i;

function foldForMatch(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateQuestionBank(questions) {
  const list = Array.isArray(questions) ? questions : [];
  const warningsByIndex = new Map();
  const seenQuestions = new Set();
  let totalWarnings = 0;

  list.forEach((q, idx) => {
    const warnings = [];
    if (q?.multipleCorrect) {
      warnings.push('Dữ liệu gốc đánh dấu >1 đáp án đúng (đã giữ phương án đầu tiên).');
    }

    const opts = Array.isArray(q?.a) ? q.a : [];
    const seenOpts = new Set();
    let hasDupOpt = false;
    let hasShuffleSensitive = false;
    let hasMergedHint = false;

    for (const opt of opts) {
      const rawOptText = String(opt?.text ?? '').trim();
      if (MERGED_OPTION_HINT_RE.test(rawOptText)) {
        hasMergedHint = true;
      }
      const folded = foldForMatch(rawOptText);
      if (!folded) continue;
      if (seenOpts.has(folded)) {
        hasDupOpt = true;
      } else {
        seenOpts.add(folded);
      }
      if (SHUFFLE_SENSITIVE_PATTERN.test(folded)) {
        hasShuffleSensitive = true;
      }
    }

    if (hasMergedHint) {
      warnings.push('Nghi ngờ có phương án bị gộp chung (chứa nhãn B./C./D. bên trong) — vui lòng kiểm tra lại.');
    }
    if (hasDupOpt) {
      warnings.push('Có phương án bị trùng nội dung trong câu này.');
    }
    if (hasShuffleSensitive) {
      warnings.push('Có phương án phụ thuộc thứ tự ("Cả A và B" / "Tất cả trên") — dễ sai khi xáo trộn đáp án.');
    }

    const rawQText = String(q?.q ?? '').trim();
    if (PLACEHOLDER_QUESTION_RE.test(rawQText)) {
      warnings.push('Câu hỏi thiếu nội dung đề bài (có thể thuộc bài đọc điền từ) — cần kiểm tra lại.');
    }

    const foldedQ = foldForMatch(rawQText);
    if (foldedQ) {
      if (seenQuestions.has(foldedQ)) {
        warnings.push('Nội dung câu hỏi bị trùng với câu khác trong danh sách.');
      } else {
        seenQuestions.add(foldedQ);
      }
    }

    if (warnings.length > 0) {
      warningsByIndex.set(idx, warnings);
      totalWarnings += warnings.length;
    }
  });

  return {
    totalWarnings,
    affectedCount: warningsByIndex.size,
    warningsByIndex
  };
}

export function assessScanConfidence(questions, validationReport = null) {
  const list = Array.isArray(questions) ? questions : [];
  const total = list.length;
  if (total === 0) {
    return {
      needsAiAssist: false,
      placeholderQuestionCount: 0,
      missingAnswerCount: 0,
      warningCount: 0,
      reasons: []
    };
  }

  const report = validationReport || validateQuestionBank(list);
  const placeholderQuestionCount = list.reduce(
    (acc, q) => acc + (PLACEHOLDER_QUESTION_RE.test(String(q?.q ?? '').trim()) ? 1 : 0),
    0
  );
  const missingAnswerCount = countMissingAnswers(list);
  const warningCount = report.affectedCount || 0;

  const reasons = [];
  if (placeholderQuestionCount > 0) {
    reasons.push(`${placeholderQuestionCount} câu thiếu nội dung đề bài (có thể thuộc bài đọc điền từ)`);
  }
  if (missingAnswerCount / total >= 0.5) {
    reasons.push(`${missingAnswerCount}/${total} câu chưa có đáp án đúng`);
  }
  if (warningCount > 0 && warningCount / total >= 0.2) {
    reasons.push(`${warningCount} câu có cảnh báo cấu trúc/logic`);
  }

  return {
    needsAiAssist: reasons.length > 0,
    placeholderQuestionCount,
    missingAnswerCount,
    warningCount,
    reasons
  };
}

export function splitTextIntoAiChunks(text, maxChars = 15000) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let cursor = 0;

  while (cursor < clean.length) {
    let end = Math.min(cursor + maxChars, clean.length);
    if (end < clean.length) {
      const minBoundary = cursor + Math.floor(maxChars * 0.6);
      const breakAtDoubleNewline = clean.lastIndexOf('\n\n', end);
      const breakAtNewline = clean.lastIndexOf('\n', end);
      const breakAtSpace = clean.lastIndexOf(' ', end);

      if (breakAtDoubleNewline >= minBoundary) {
        end = breakAtDoubleNewline;
      } else if (breakAtNewline >= minBoundary) {
        end = breakAtNewline;
      } else if (breakAtSpace >= minBoundary) {
        end = breakAtSpace;
      }
    }

    const slice = clean.slice(cursor, end).trim();
    if (slice) chunks.push(slice);
    cursor = end;
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++;
  }

  return chunks;
}

export function buildRepresentativeAiExcerpt(text, maxChars = 15000) {
  const clean = String(text ?? '').trim();
  if (clean.length <= maxChars) return clean;

  const sep = '\n\n...\n\n';
  const partBudget = Math.floor((maxChars - sep.length * 2) / 3);
  const head = clean.slice(0, partBudget).trim();
  const midStart = Math.max(0, Math.floor((clean.length - partBudget) / 2));
  const mid = clean.slice(midStart, midStart + partBudget).trim();
  const tail = clean.slice(clean.length - partBudget).trim();
  return `${head}${sep}${mid}${sep}${tail}`;
}
