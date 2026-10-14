/**
 * QuickQuiz Word Parser (.docx)
 * Sử dụng thư viện Mammoth.js Client-side
 */
export async function parseDocxFile(file) {
  if (!window.mammoth) {
    throw new Error('Thư viện Mammoth.js chưa sẵn sàng.');
  }

  const arrayBuffer = await file.arrayBuffer();
  const result = await window.mammoth.extractRawText({ arrayBuffer });
  const rawText = result.value || '';
  return rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}
