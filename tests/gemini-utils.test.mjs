import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGeminiJson, sanitizeQuestionList } from '../functions/_shared/gemini.js';

test('parseGeminiJson strips markdown fences and trailing commas', () => {
  const raw = '```json\n[\n  {"q": "Test?", "a": [{"text": "A", "correct": true,}, {"text": "B"}]},\n]\n```';
  const parsed = parseGeminiJson(raw);
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].q, 'Test?');
});

test('parseGeminiJson rescues truncated JSON array keeping complete objects', () => {
  const truncated = `[
    {"q": "Q1", "a": [{"text": "A", "correct": true}, {"text": "B"}]},
    {"q": "Q2", "a": [{"text": "C", "correct": true}, {"text": "D"}]},
    {"q": "Q3", "a": [{"text": "Incompl`;
  const parsed = parseGeminiJson(truncated);
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1].q, 'Q2');
});

test('sanitizeQuestionList normalizes letter hint and filters invalid questions', () => {
  const input = [
    {
      question: 'Valid with hint',
      options: ['Opt 1', 'Opt 2', 'Opt 3'],
      answer: 'B'
    },
    {
      q: 'Invalid no answer',
      a: [{ text: 'Only 1' }]
    }
  ];
  const valid = sanitizeQuestionList(input);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].a[1].correct, true);
  assert.equal(valid[0].a[0].correct, undefined);
});

test('sanitizeQuestionList rejects duplicate options and under-4 options when rejectDuplicateOptions is enabled', () => {
  const input = [
    {
      q: 'Duplicate options (D and E identical)',
      a: [
        { text: 'Hòn Đỉnh Hương.', correct: true },
        { text: 'Hòn Trống Mái.' },
        { text: 'Đảo Ti Tốp.' },
        { text: 'Hang Sửng Sốt.' },
        { text: 'hang sửng sốt' }
      ]
    },
    {
      q: 'Valid 4 distinct options',
      a: [
        { text: 'Hòn Đỉnh Hương.', correct: true },
        { text: 'Hòn Trống Mái.' },
        { text: 'Đảo Ti Tốp.' },
        { text: 'Hang Sửng Sốt.' }
      ]
    }
  ];

  const strictValid = sanitizeQuestionList(input, { rejectDuplicateOptions: true, minOptions: 4 });
  assert.equal(strictValid.length, 1);
  assert.equal(strictValid[0].q, 'Valid 4 distinct options');

  const defaultValid = sanitizeQuestionList(input);
  assert.equal(defaultValid.length, 2);
});
