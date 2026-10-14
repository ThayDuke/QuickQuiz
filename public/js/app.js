import { parsePlainText, readFileAsText } from './parsers/text-parser.js';
import { parseDocxFile } from './parsers/docx-parser.js';
import { parseXlsxFile } from './parsers/xlsx-parser.js';
import { scanQuestionsFromText, scanQuestionsFromExcelRows } from './scanner/rule-scanner.js';
import { buildStandaloneQuizHtml } from './generator/qtemp-builder.js';

let currentQuestions = [];

// DOM Elements
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const rawInput = document.getElementById('rawInput');
const quizTitle = document.getElementById('quizTitle');
const btnScan = document.getElementById('btnScan');
const btnAiGenerate = document.getElementById('btnAiGenerate');
const btnClearText = document.getElementById('btnClearText');
const previewPanel = document.getElementById('previewPanel');
const questionsContainer = document.getElementById('questionsContainer');
const questionCountBadge = document.getElementById('questionCountBadge');
const btnDownloadHtml = document.getElementById('btnDownloadHtml');
const btnPublish = document.getElementById('btnPublish');
const toastEl = document.getElementById('toast');

// Modals
const aiConfirmModal = document.getElementById('aiConfirmModal');
const btnAiAccept = document.getElementById('btnAiAccept');
const btnAiCancel = document.getElementById('btnAiCancel');

const publishModal = document.getElementById('publishModal');
const publishedUrlInput = document.getElementById('publishedUrlInput');
const btnCopyUrl = document.getElementById('btnCopyUrl');
const btnOpenQuiz = document.getElementById('btnOpenQuiz');
const btnClosePublishModal = document.getElementById('btnClosePublishModal');

const settingsModal = document.getElementById('settingsModal');
const btnSettings = document.getElementById('btnSettings');
const btnCloseSettings = document.getElementById('btnCloseSettings');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const customApiKeyInput = document.getElementById('customApiKeyInput');
const btnThemeToggle = document.getElementById('btnThemeToggle');

// Init
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initSettings();
  initEventListeners();
});

function initTheme() {
  const savedTheme = localStorage.getItem('qq_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeIcon(savedTheme);
}

function updateThemeIcon(theme) {
  if (!btnThemeToggle) return;
  btnThemeToggle.innerHTML = theme === 'light' 
    ? '<i class="fa-solid fa-sun"></i>' 
    : '<i class="fa-solid fa-moon"></i>';
}

function initSettings() {
  const savedKey = localStorage.getItem('qq_gemini_key') || '';
  if (customApiKeyInput) customApiKeyInput.value = savedKey;
}

function initEventListeners() {
  // Theme Toggle
  btnThemeToggle.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('qq_theme', next);
    updateThemeIcon(next);
  });

  // Settings
  btnSettings.addEventListener('click', () => settingsModal.hidden = false);
  btnCloseSettings.addEventListener('click', () => settingsModal.hidden = true);
  btnSaveSettings.addEventListener('click', () => {
    localStorage.setItem('qq_gemini_key', customApiKeyInput.value.trim());
    settingsModal.hidden = true;
    showToast('Đã lưu cài đặt API Key.');
  });

  // Clear text
  btnClearText.addEventListener('click', () => {
    rawInput.value = '';
    showToast('Đã xóa nội dung.');
  });

  // File Drag & Drop
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files?.length) {
      handleFile(e.dataTransfer.files[0]);
    }
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      handleFile(e.target.files[0]);
    }
  });

  // Scan & AI triggers
  btnScan.addEventListener('click', handleScan);
  btnAiGenerate.addEventListener('click', () => requestAiGeneration(false));
  btnAiAccept.addEventListener('click', () => {
    aiConfirmModal.hidden = true;
    requestAiGeneration(true);
  });
  btnAiCancel.addEventListener('click', () => aiConfirmModal.hidden = true);

  // Download & Publish
  btnDownloadHtml.addEventListener('click', handleDownloadHtml);
  btnPublish.addEventListener('click', handlePublish);
  btnClosePublishModal.addEventListener('click', () => publishModal.hidden = true);
  btnCopyUrl.addEventListener('click', () => {
    publishedUrlInput.select();
    navigator.clipboard.writeText(publishedUrlInput.value);
    showToast('Đã sao chép link vào clipboard!');
  });
}

async function handleFile(file) {
  showToast(`Đang đọc file ${file.name}...`);
  const name = file.name.toLowerCase();
  
  // Cập nhật tên đề thi từ tên file nếu chưa đổi
  const baseName = file.name.replace(/\.[^/.]+$/, '');
  if (!quizTitle.value || quizTitle.value === 'Bài trắc nghiệm - DEC') {
    quizTitle.value = baseName;
  }

  try {
    if (name.endsWith('.docx')) {
      const text = await parseDocxFile(file);
      rawInput.value = text;
      showToast('Đã bóc tách văn bản từ Word!');
      handleScan();
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const { rows, text } = await parseXlsxFile(file);
      rawInput.value = text;
      const res = scanQuestionsFromExcelRows(rows);
      if (res.hasStructure) {
        setQuestions(res.questions);
        showToast(`Đã nhận diện ${res.questions.length} câu hỏi từ Excel!`);
      } else {
        handleScan();
      }
    } else if (name.endsWith('.txt')) {
      const text = await readFileAsText(file);
      rawInput.value = text;
      handleScan();
    } else if (name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg')) {
      await handleImageOcr(file);
    } else {
      showToast('Định dạng file không được hỗ trợ.', 'error');
    }
  } catch (err) {
    showToast(err.message || 'Lỗi khi xử lý file.', 'error');
  }
}

async function handleImageOcr(file) {
  showToast('Đang gửi ảnh lên Gemini Vision để OCR...', 'info');
  const reader = new FileReader();
  reader.readAsDataURL(file);
  reader.onload = async () => {
    const base64Data = reader.result;
    const customKey = localStorage.getItem('qq_gemini_key') || '';

    try {
      const res = await fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Data,
          mimeType: file.type || 'image/jpeg',
          customApiKey: customKey
        })
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Lỗi xử lý OCR');
      }

      if (data.questions && data.questions.length > 0) {
        setQuestions(data.questions);
        rawInput.value = JSON.stringify(data.questions, null, 2);
        showToast(`OCR thành công! Đã trích xuất ${data.questions.length} câu hỏi.`);
      } else {
        showToast('Không tìm thấy câu hỏi trong ảnh.', 'error');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

function handleScan() {
  const text = rawInput.value.trim();
  if (!text) {
    showToast('Vui lòng nhập dữ liệu hoặc tải file trước khi quét.', 'error');
    return;
  }

  const result = scanQuestionsFromText(text);
  if (result.hasStructure) {
    setQuestions(result.questions);
    showToast(`Đã nhận diện thành công ${result.questions.length} câu hỏi!`);
  } else {
    // Kích hoạt Fallback AI Modal
    aiConfirmModal.hidden = false;
  }
}

async function requestAiGeneration(isApproved) {
  const text = rawInput.value.trim();
  if (!text) {
    showToast('Chưa có nội dung để AI tạo câu hỏi.', 'error');
    return;
  }

  showToast('Đang gọi AI tạo bài trắc nghiệm chuẩn DEC...', 'info');
  const customKey = localStorage.getItem('qq_gemini_key') || '';

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        questionCount: 10,
        customApiKey: customKey,
        topic: quizTitle.value.trim()
      })
    });

    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Lỗi sinh câu hỏi AI');
    }

    if (data.questions && data.questions.length > 0) {
      setQuestions(data.questions);
      rawInput.value = JSON.stringify(data.questions, null, 2);
      showToast(`AI đã tạo thành công ${data.questions.length} câu hỏi chuẩn DEC!`);
    } else {
      showToast('AI không thể tạo câu hỏi từ nội dung này.', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function setQuestions(questions) {
  currentQuestions = questions;
  renderQuestionsPreview();
  previewPanel.style.display = 'block';
  previewPanel.scrollIntoView({ behavior: 'smooth' });
}

function renderQuestionsPreview() {
  questionCountBadge.textContent = currentQuestions.length;
  questionsContainer.innerHTML = '';

  currentQuestions.forEach((q, qIdx) => {
    const card = document.createElement('div');
    card.className = 'question-card';

    let optionsHtml = '';
    (q.a || []).forEach((opt, optIdx) => {
      const isCorrect = opt.correct ? 'is-correct' : '';
      const checkIcon = opt.correct ? '<i class="fa-solid fa-check"></i>' : '';
      optionsHtml += `
        <div class="option-pill ${isCorrect}">
          <span><b>${String.fromCharCode(65 + optIdx)}.</b> ${escapeHtml(opt.text)}</span>
          ${checkIcon}
        </div>
      `;
    });

    const explanationHtml = q.a?.find(opt => opt.correct)?.explanation || '';

    card.innerHTML = `
      <div class="q-title">Câu ${qIdx + 1}: ${escapeHtml(q.q)}</div>
      <div class="options-grid">${optionsHtml}</div>
      ${explanationHtml ? `<div class="explanation-box">💡 <b>Giải thích:</b> ${escapeHtml(explanationHtml)}</div>` : ''}
    `;

    questionsContainer.appendChild(card);
  });
}

async function handleDownloadHtml() {
  if (!currentQuestions.length) {
    showToast('Chưa có câu hỏi để xuất file.', 'error');
    return;
  }

  showToast('Đang đóng gói file QTemp.html...');
  try {
    const title = quizTitle.value.trim() || 'DEC Quiz';
    const html = await buildStandaloneQuizHtml(title, currentQuestions);

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFilename(title)}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast('Đã tải bài thi về máy!');
  } catch (err) {
    showToast(err.message || 'Lỗi khi đóng gói HTML', 'error');
  }
}

async function handlePublish() {
  if (!currentQuestions.length) {
    showToast('Chưa có câu hỏi để xuất bản.', 'error');
    return;
  }

  showToast('Đang xuất bản lên Cloudflare...');
  try {
    const title = quizTitle.value.trim() || 'DEC Quiz';
    const html = await buildStandaloneQuizHtml(title, currentQuestions);

    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        html,
        questionsCount: currentQuestions.length
      })
    });

    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Lỗi xuất bản bài thi');
    }

    publishedUrlInput.value = data.url;
    btnOpenQuiz.href = data.url;
    publishModal.hidden = false;
    showToast('Xuất bản thành công!');
  } catch (err) {
    showToast(err.message || 'Lỗi xuất bản', 'error');
  }
}

function showToast(msg, type = 'info') {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.className = `toast ${type}`;
  toastEl.style.display = 'flex';
  setTimeout(() => {
    toastEl.style.display = 'none';
  }, 4000);
}

function escapeHtml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeFilename(title) {
  return (title || 'quiz').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
}
