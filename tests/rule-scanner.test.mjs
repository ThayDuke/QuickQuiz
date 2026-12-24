import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scanQuestionsFromText,
  detectExcelSchema,
  extractQuestionsBySchema,
  validateQuestionBank,
  assessScanConfidence,
  splitTextIntoAiChunks,
  buildRepresentativeAiExcerpt
} from '../public/js/scanner/rule-scanner.js';

test('Excel extractor preserves option slot index when middle option cell is empty', () => {
  const rows = [
    ['Câu hỏi', 'A', 'B', 'C', 'D', 'Đáp án đúng', 'Giải thích'],
    ['2 + 2 = ?', '3', '', '4', '5', 'C', 'Vì 2 + 2 = 4']
  ];
  const schema = detectExcelSchema(rows);
  assert.ok(schema);

  const result = extractQuestionsBySchema(rows, schema);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  const q = result.questions[0];
  assert.deepEqual(
    q.a.map((o) => ({ text: o.text, correct: Boolean(o.correct) })),
    [
      { text: '3', correct: false },
      { text: '4', correct: true },
      { text: '5', correct: false }
    ]
  );
  assert.equal(q.a[1].explanation, 'Vì 2 + 2 = 4');
});

test('Excel extractor skips row if correctCol points to an empty cell', () => {
  const rows = [
    ['Câu hỏi', 'A', 'B', 'C', 'D', 'Đáp án đúng'],
    ['Thủ đô Việt Nam?', 'Hà Nội', '', 'Đà Nẵng', 'Huế', 'B']
  ];
  const schema = detectExcelSchema(rows);
  const result = extractQuestionsBySchema(rows, schema);
  assert.equal(result.questions.length, 0);
  assert.equal(result.skippedCount, 1);
});

test('Excel extractor retains questions with missingAnswer when correctCol is absent', () => {
  const rows = [
    ['Câu hỏi', 'A', 'B', 'C', 'D'],
    ['Chọn từ đúng', 'Go', 'Went', 'Gone', 'Going']
  ];
  const schema = detectExcelSchema(rows);
  assert.equal(schema.correctCol, -1);

  const result = extractQuestionsBySchema(rows, schema);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].missingAnswer, true);
  assert.equal(result.missingAnswerCount, 1);
});

test('Text scanner splits inline C/D options and ignores bare numbered items inside stem', () => {
  const input = `Câu 1: Cho các bước sau:
1. Bước một
3. Bước ba
A. Sai   B. Đúng
C. Khác   D. Tất cả
Đáp án: B`;

  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].a.length, 4);
  assert.equal(result.questions[0].a[1].correct, true);
  assert.match(result.questions[0].q, /1\. Bước một/);
  assert.match(result.questions[0].q, /3\. Bước ba/);
});

test('Text scanner parses relaxed JS object literal safely without eval', () => {
  const input = `const bank = [
    {
      q: 'Hello means?',
      a: [
        { text: 'Xin chào', correct: true, explanation: 'Đúng' },
        { text: 'Tạm biệt' },
      ],
    },
  ];`;
  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].a[0].correct, true);
});

test('validateQuestionBank detects multipleCorrect, duplicate options, shuffle-sensitive options, and duplicate questions', () => {
  const input = JSON.stringify([
    {
      q: 'Câu hỏi trùng',
      a: [
        { text: 'Phương án 1', correct: true },
        { text: 'Phương án 1', correct: true },
        { text: 'Cả A và B đều đúng' }
      ]
    },
    {
      q: 'Câu hỏi trùng',
      a: [
        { text: 'All of the above', correct: true },
        { text: 'Other' }
      ]
    }
  ]);

  const scanned = scanQuestionsFromText(input);
  assert.equal(scanned.hasStructure, true);
  assert.equal(scanned.questions[0].multipleCorrect, true);

  const report = validateQuestionBank(scanned.questions);
  assert.equal(report.affectedCount, 2);
  assert.equal(report.warningsByIndex.get(0).length, 3);
  assert.equal(report.warningsByIndex.get(1).length, 2);
});

test('Text scanner infers single emphasized option from Word formatting and strips [[MARK]] tokens', () => {
  const input = `
    [[MARK]]Câu 1:[[/MARK]] Thủ đô của Việt Nam là gì?
    [[MARK]]A.[[/MARK]] TP. Hồ Chí Minh
    [[MARK]]B.[[/MARK]] [[MARK]]Hà Nội[[/MARK]]
    [[MARK]]C.[[/MARK]] Đà Nẵng
    [[MARK]]D.[[/MARK]] Cần Thơ
  `;
  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].q, 'Thủ đô của Việt Nam là gì?');
  assert.equal(result.questions[0].a[1].text, 'Hà Nội');
  assert.equal(result.questions[0].a[1].correct, true);
  assert.equal(result.questions[0].missingAnswer, undefined);
});

test('splitTextIntoAiChunks and buildRepresentativeAiExcerpt split long text cleanly', () => {
  const para = 'Đây là một đoạn văn bản kiến thức mẫu dùng để kiểm tra chia nhỏ.\n';
  const longText = para.repeat(500);
  const chunks = splitTextIntoAiChunks(longText, 15000);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 15000));

  const excerpt = buildRepresentativeAiExcerpt(longText, 15000);
  assert.ok(excerpt.length <= 15000);
  assert.ok(excerpt.includes('...'));
});

test('Text scanner splits inline A/B and C/D options even when separated by a single space', () => {
  const input = `32. What food should we avoid eating?
A. Vegetables B. Fruits
C. Fast food D. Balanced food`;

  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.deepEqual(
    result.questions[0].a.map((o) => o.text),
    ['Vegetables', 'Fruits', 'Fast food', 'Balanced food']
  );
});

test('Text scanner separates question number from inline options on the same line', () => {
  const input = `13.A. tourist B. puppet C. region D. prefer
36. A. into\tB. on\tC. at\tD. from`;

  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 2);
  assert.deepEqual(
    result.questions[0].a.map((o) => o.text),
    ['tourist', 'puppet', 'region', 'prefer']
  );
  assert.deepEqual(
    result.questions[1].a.map((o) => o.text),
    ['into', 'on', 'at', 'from']
  );
});

test('Text scanner does not false-split abbreviations inside single-spaced inline options', () => {
  const input = `1. Who wrote the report?
A. Mr. B. Smith   B. Ms. C. Brown   C. Dr. D. Lee   D. Prof. E. Tan`;

  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.deepEqual(
    result.questions[0].a.map((o) => o.text),
    ['Mr. B. Smith', 'Ms. C. Brown', 'Dr. D. Lee', 'Prof. E. Tan']
  );
});

test('validateQuestionBank flags suspected merged option markers', () => {
  const report = validateQuestionBank([
    {
      q: 'What food should we avoid eating?',
      a: [
        { text: 'Vegetables B. Fruits', correct: true },
        { text: 'Fast food D. Balanced food' }
      ]
    }
  ]);
  assert.equal(report.affectedCount, 1);
  assert.match(report.warningsByIndex.get(0)[0], /bị gộp chung/);
});

test('Text scanner stops option capture at Roman-numeral or scored section headings', () => {
  const input = `40. A. master\tB. eat\tC. buy\tD. sell
IV. WRITING (2.0 points)
A. Rewrite the second sentence so that it has a similar meaning to the first one.`;

  const result = scanQuestionsFromText(input);
  assert.equal(result.hasStructure, true);
  assert.equal(result.questions.length, 1);
  assert.deepEqual(
    result.questions[0].a.map((o) => o.text),
    ['master', 'eat', 'buy', 'sell']
  );
});

test('validateQuestionBank and assessScanConfidence flag placeholder Cloze questions and missing answers', () => {
  const clean = [
    { q: '2 + 2 = ?', a: [{ text: '4', correct: true }, { text: '3' }, { text: '5' }, { text: '6' }] }
  ];
  assert.equal(assessScanConfidence(clean).needsAiAssist, false);

  const noisy = [
    { q: 'Câu hỏi 40', a: [{ text: 'master' }, { text: 'eat' }, { text: 'buy' }, { text: 'sell' }], missingAnswer: true }
  ];
  const validation = validateQuestionBank(noisy);
  assert.match(validation.warningsByIndex.get(0)[0], /thiếu nội dung đề bài/);

  const confidence = assessScanConfidence(noisy, validation);
  assert.equal(confidence.needsAiAssist, true);
  assert.equal(confidence.placeholderQuestionCount, 1);
  assert.equal(confidence.missingAnswerCount, 1);
});
