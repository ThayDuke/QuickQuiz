/**
 * QuickQuiz Image Preprocessor for Gemini Vision OCR
 * Thu phóng và nén ảnh ngay trên trình duyệt bằng Canvas (< 100ms, 0 dependency ngoài)
 */

const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_JPEG_QUALITY = 0.82;

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Không thể giải mã tệp hình ảnh.'));
    };
    img.src = objectUrl;
  });
}

export async function prepareImageForOcr(file, options = {}) {
  const maxDimension = Number(options.maxDimension) || DEFAULT_MAX_DIMENSION;
  const quality = Number(options.quality) || DEFAULT_JPEG_QUALITY;

  const img = await loadImageElement(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  if (!srcWidth || !srcHeight) {
    throw new Error('Kích thước hình ảnh không hợp lệ.');
  }

  const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight));
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Trình duyệt không hỗ trợ xử lý ảnh Canvas 2D.');
  }

  // Tô nền trắng để ảnh PNG trong suốt có chữ đen vẫn rõ nét sau khi xuất JPEG
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return {
    dataUrl,
    mimeType: 'image/jpeg',
    width: targetWidth,
    height: targetHeight
  };
}
