import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  escapeHtml,
  serializeForInlineScript,
  renderQuizTemplateHtml
} from '../public/js/generator/qqtemp-builder.js';

test('escapeHtml and serializeForInlineScript neutralize script-breaking sequences', () => {
  assert.equal(escapeHtml('<script>"test"</script>'), '&lt;script&gt;&quot;test&quot;&lt;/script&gt;');
  const serialized = serializeForInlineScript([{ q: '</script><img onerror=alert(1)>' }]);
  assert.equal(serialized.includes('</script>'), false);
  assert.equal(serialized.includes('\\u003c/script\\u003e'), true);
});

test('renderQuizTemplateHtml injects title, questions, and timeLimit into QQTemp.html', () => {
  const templatePath = path.resolve('public/templates/QQTemp.html');
  const template = fs.readFileSync(templatePath, 'utf8');
  const html = renderQuizTemplateHtml(
    template,
    'Đề kiểm tra <XSS>',
    [
      {
        q: 'Câu 1?',
        a: [
          { text: 'Đúng', correct: true, explanation: 'OK' },
          { text: 'Sai', explanation: 'No' }
        ]
      }
    ],
    { timeLimitMinutes: 45 }
  );

  assert.match(html, /<title>Đề kiểm tra &lt;XSS&gt; - DEC Quiz<\/title>/);
  assert.match(html, /const QUIZ_TIME_LIMIT_MINUTES = 45;/);
  assert.match(html, /const FRESH_QUIZ_SESSION = false;/);
  assert.match(html, /const DEFAULT_QUESTION_COUNT = 1;/);
  assert.match(html, /let fullQuestionBank = \[\{"q":"Câu 1\?"/);

  const freshHtml = renderQuizTemplateHtml(
    template,
    'Làm bài nhanh',
    [{ q: 'Câu 1?', a: [{ text: 'A', correct: true }] }],
    { freshSession: true }
  );
  assert.match(freshHtml, /const FRESH_QUIZ_SESSION = true;/);
});
