/**
 * QuickQuiz Excel Parser (.xlsx, .xls)
 * Sử dụng thư viện SheetJS Client-side
 */
export async function parseXlsxFile(file) {
  if (!window.XLSX) {
    throw new Error('Thư viện SheetJS (XLSX) chưa sẵn sàng.');
  }

  const arrayBuffer = await file.arrayBuffer();
  const workbook = window.XLSX.read(arrayBuffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[firstSheetName];

  // Xuất dưới dạng mảng 2 chiều
  const rows = window.XLSX.utils.sheet_to_json(worksheet, { header: 1 });
  
  // Kiểm tra xem có cấu trúc bảng câu hỏi hay dạng text
  return {
    rows,
    text: rows.map(r => r.join('\t')).join('\n')
  };
}
