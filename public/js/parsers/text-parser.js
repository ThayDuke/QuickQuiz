/**
 * QuickQuiz Text Parser
 */
export function parsePlainText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

export async function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result || '');
    reader.onerror = () => reject(new Error('Không thể đọc file văn bản.'));
    reader.readAsText(file, 'utf-8');
  });
}
