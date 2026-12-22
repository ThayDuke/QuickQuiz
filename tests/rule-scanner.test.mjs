import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scanQuestionsFromText,
  detectExcelSchema,
  extractQuestionsBySchema,
  validateQuestionBank,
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
