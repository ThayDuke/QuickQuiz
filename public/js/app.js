import { readFileAsText } from './parsers/text-parser.js';
import { parseDocxFile } from './parsers/docx-parser.js';
import { parseXlsxFile } from './parsers/xlsx-parser.js';
import { prepareImageForOcr } from './parsers/image-ocr-parser.js';
import {
  scanQuestionsFromText,
  scanQuestionsFromExcelSheets,
  extractQuestionsBySchema,
  isQuestionAnswered,
  countMissingAnswers,
  validateQuestionBank,
  assessScanConfidence,
  splitTextIntoAiChunks,
  buildRepresentativeAiExcerpt
} from './scanner/rule-scanner.js';
import { buildStandaloneQuizHtml, escapeHtml } from './generator/qqtemp-builder.js';

const STORAGE_KEY_API = 'qq_gemini_key';
const STORAGE_KEY_DRAFT = 'qq_draft_v1';
const QUESTION_MIN = 1;
const QUESTION_MAX = 100;
const TIME_MIN = 0; // 0 = không giới hạn thời gian
const TIME_MAX = 180;
const AI_BATCH_SIZE = 10;
const AI_MAX_INPUT_CHARS = 15000;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_DRAFT_RAW_CHARS = 180000;

let fullBankQuestions = [];
let currentQuestions = [];
let currentBranch = 'normalized'; // 'normalized' | 'ai'
let pendingQuotaRetry = null;
let activeAbortController = null;
let editingQuestionIndex = -1;
let hasCustomQuizTitle = false;

// DOM Elements
const quizTitle = document.getElementById('quizTitle');
const importBankBtn = document.getElementById('importBankBtn');
const fileInput = document.getElementById('fileInput');
const rawInput = document.getElementById('rawInput');
const btnClearText = document.getElementById('btnClearText');
const clearAllBtn = document.getElementById('clearAllBtn');

const questionCountInput = document.getElementById('questionCountInput');
const timeLimitInput = document.getElementById('timeLimitInput');

const btnScan = document.getElementById('btnScan');
const btnCancelAi = document.getElementById('btnCancelAi');
const btnSaveDraft = document.getElementById('btnSaveDraft');
const btnRestoreDraft = document.getElementById('btnRestoreDraft');
const statusEl = document.getElementById('status');

const previewPanel = document.getElementById('previewPanel');
const questionCountBadge = document.getElementById('questionCountBadge');
const previewSubtitle = document.getElementById('previewSubtitle');
const questionsContainer = document.getElementById('questionsContainer');
const btnAiNormalize = document.getElementById('btnAiNormalize');
const btnAiTopUp = document.getElementById('btnAiTopUp');
const topUpTargetSpan = document.getElementById('topUpTargetSpan');
const btnPlayNow = document.getElementById('btnPlayNow');
const btnPublish = document.getElementById('btnPublish');
const btnDownloadHtml = document.getElementById('btnDownloadHtml');

// Modals & Overlays
const aiConfirmModal = document.getElementById('aiConfirmModal');
const aiConfirmQuestionInput = document.getElementById('aiConfirmQuestionInput');
const aiConfirmTimeInput = document.getElementById('aiConfirmTimeInput');
const aiConfirmBatchNote = document.getElementById('aiConfirmBatchNote');
const btnAiAccept = document.getElementById('btnAiAccept');
const btnAiCancel = document.getElementById('btnAiCancel');

const quotaAlertModal = document.getElementById('quotaAlertModal');
const quotaApiKeyInput = document.getElementById('quotaApiKeyInput');
const btnQuotaSave = document.getElementById('btnQuotaSave');
const btnQuotaCancel = document.getElementById('btnQuotaCancel');

const settingsModal = document.getElementById('settingsModal');
const btnSettings = document.getElementById('btnSettings');
const btnCloseSettings = document.getElementById('btnCloseSettings');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const customApiKeyInput = document.getElementById('customApiKeyInput');

const guideModal = document.getElementById('guideModal');
const btnGuide = document.getElementById('btnGuide');
const btnCloseGuide = document.getElementById('btnCloseGuide');

const publishModal = document.getElementById('publishModal');
const publishedUrlInput = document.getElementById('publishedUrlInput');
const btnCopyUrl = document.getElementById('btnCopyUrl');
const btnRevokeUrl = document.getElementById('btnRevokeUrl');
const btnOpenQuiz = document.getElementById('btnOpenQuiz');
const btnClosePublishModal = document.getElementById('btnClosePublishModal');

const statusAlertModal = document.getElementById('statusAlertModal');
const statusAlertIcon = document.getElementById('statusAlertIcon');
const statusAlertTitle = document.getElementById('statusAlertTitle');
const statusAlertMessage = document.getElementById('statusAlertMessage');
const statusProgressBox = document.getElementById('statusProgressBox');
const statusProgressLabel = document.getElementById('statusProgressLabel');
const statusProgressPercent = document.getElementById('statusProgressPercent');
const statusProgressTrack = statusProgressBox?.querySelector('.qq-progress-track');
const statusProgressFill = document.getElementById('statusProgressFill');
const btnStatusAbort = document.getElementById('btnStatusAbort');
const btnStatusClose = document.getElementById('btnStatusClose');
const toastContainer = document.getElementById('toastContainer');

const LAST_PUBLISH_STORAGE_KEY = 'qq_last_published_v1';
let lastPublishedCache = null;
let statusAutoCloseTimer = null;
let isStatusTaskRunning = false;

const quizRunnerOverlay = document.getElementById('quizRunnerOverlay');
const quizRunnerFrame = document.getElementById('quizRunnerFrame');
const btnCloseRunner = document.getElementById('btnCloseRunner');

document.addEventListener('DOMContentLoaded', () => {
  initSettings();
  initSteppers();
  initEventListeners();
  syncRestoreDraftButton();
});

function initSettings() {
  const savedKey = localStorage.getItem(STORAGE_KEY_API) || '';
  if (customApiKeyInput) customApiKeyInput.value = savedKey;
}

function getCustomApiKey() {
  return (localStorage.getItem(STORAGE_KEY_API) || '').trim();
}

function saveCustomApiKey(key) {
  const clean = (key || '').trim();
  if (clean) {
    localStorage.setItem(STORAGE_KEY_API, clean);
  } else {
    localStorage.removeItem(STORAGE_KEY_API);
  }
  if (customApiKeyInput) customApiKeyInput.value = clean;
}

function clampQuestionCount(raw) {
  const num = parseInt(String(raw ?? '').replace(/\D/g, ''), 10);
  if (!Number.isFinite(num) || num < QUESTION_MIN) return QUESTION_MIN;
  return Math.min(QUESTION_MAX, num);
}

function clampTimeLimit(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits === '') return TIME_MIN;
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num) || num <= TIME_MIN) return TIME_MIN;
  return Math.min(TIME_MAX, num);
}

function getQuestionCount() {
  return clampQuestionCount(questionCountInput?.value ?? 20);
}

function getTimeLimitMinutes() {
  return clampTimeLimit(timeLimitInput?.value ?? 20);
}

function isTimeStepperInput(input) {
  return input === timeLimitInput || input === aiConfirmTimeInput;
}

function isModalStepperInput(input) {
  return input === aiConfirmQuestionInput || input === aiConfirmTimeInput;
}

function clampStepperInputValue(input, rawValue) {
  return isTimeStepperInput(input)
    ? clampTimeLimit(rawValue)
    : clampQuestionCount(rawValue);
}

function updateAiConfirmModalState() {
  const count = clampQuestionCount(aiConfirmQuestionInput?.value ?? getQuestionCount());
  const time = clampTimeLimit(aiConfirmTimeInput?.value ?? getTimeLimitMinutes());

  if (aiConfirmBatchNote) {
    if (count <= 10) {
      aiConfirmBatchNote.textContent = `Dự kiến gọi AI 1 lượt cho ${count} câu (tối đa 10 câu/batch).`;
    } else {
      const batches = Math.ceil(count / 10);
      aiConfirmBatchNote.textContent = `Chọn ${count} câu: hệ thống sẽ tự động chia ${batches} batch (tối đa 10 câu/batch).`;
    }
  }

  document.querySelectorAll('.qq-preset-btn').forEach((btn) => {
    const targetId = btn.dataset.target;
    const val = Number(btn.dataset.value);
    const activeVal = targetId === 'aiConfirmTimeInput' ? time : count;
    btn.classList.toggle('is-active', val === activeVal);
  });
}

function openAiConfirmModal() {
  if (aiConfirmQuestionInput) aiConfirmQuestionInput.value = String(getQuestionCount());
  if (aiConfirmTimeInput) aiConfirmTimeInput.value = String(getTimeLimitMinutes());
  updateAiConfirmModalState();
  if (aiConfirmModal) aiConfirmModal.hidden = false;
}

function initSteppers() {
  const stepperInputs = [
    questionCountInput,
    timeLimitInput,
    aiConfirmQuestionInput,
    aiConfirmTimeInput
  ];

  stepperInputs.forEach((input) => {
    if (!input) return;
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 3);
      if (isModalStepperInput(input)) {
        updateAiConfirmModalState();
      } else {
        scheduleDraftSave();
      }
    });
    input.addEventListener('blur', () => {
      input.value = String(clampStepperInputValue(input, input.value));
      if (isModalStepperInput(input)) {
        updateAiConfirmModalState();
      } else {
        scheduleDraftSave();
      }
    });
  });

  document.querySelectorAll('.qq-step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wrapper = btn.closest('.qq-stepper');
      const targetId = wrapper?.dataset.target;
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;
      const delta = Number(btn.dataset.step) || 0;
      const current = parseInt(input.value, 10);
      const isTime = isTimeStepperInput(input);
      const min = isTime ? TIME_MIN : QUESTION_MIN;
      const max = isTime ? TIME_MAX : QUESTION_MAX;
      const base = Number.isFinite(current) ? current : 20;
      const next = Math.min(max, Math.max(min, base + delta));
      input.value = String(next);
      if (isModalStepperInput(input)) {
        updateAiConfirmModalState();
      } else {
        scheduleDraftSave();
      }
    });
  });

  document.querySelectorAll('.qq-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.target;
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;
      input.value = String(clampStepperInputValue(input, btn.dataset.value));
      updateAiConfirmModalState();
    });
  });
}

function scheduleDraftSave() {
  // Đã tắt lưu nháp tự động để mỗi lần mở app/link luôn sạch dữ liệu cũ
}

function saveDraftNow() {
  // No-op: chỉ lưu nháp khi người dùng bấm nút Lưu nháp
}

function readManualDraft() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRAFT);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    // Dọn các bản nháp tự động cũ chưa có cờ manual: true
    if (!draft || draft.v !== 1 || draft.manual !== true) {
      localStorage.removeItem(STORAGE_KEY_DRAFT);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

function syncRestoreDraftButton() {
  const draft = readManualDraft();
  if (btnRestoreDraft) {
    btnRestoreDraft.disabled = !draft;
    btnRestoreDraft.hidden = false;
  }
  if (btnClearText) {
    btnClearText.disabled = !draft;
  }
}

function handleSaveDraft() {
  const rawText = rawInput?.value || '';
  if (!rawText.trim() && currentQuestions.length === 0) {
    setStatus('Chưa có nội dung hoặc câu hỏi để lưu nháp.', 'warning');
    return;
  }
  try {
    const payload = {
      v: 1,
      manual: true,
      savedAt: Date.now(),
      title: quizTitle?.value || '',
      questionCount: getQuestionCount(),
      timeLimit: getTimeLimitMinutes(),
      rawText: rawText.length <= MAX_DRAFT_RAW_CHARS ? rawText : '',
      currentBranch,
      currentQuestions,
      fullBankQuestions
    };
    localStorage.setItem(STORAGE_KEY_DRAFT, JSON.stringify(payload));
    syncRestoreDraftButton();
    const countNote = currentQuestions.length > 0 ? ` (${currentQuestions.length} câu hỏi)` : '';
    setStatus(`Đã lưu bản nháp vào trình duyệt${countNote}.`, 'success');
  } catch {
    setStatus('Không thể lưu nháp do bộ nhớ trình duyệt đầy.', 'error');
  }
}

function handleRestoreDraft() {
  const draft = readManualDraft();
  if (!draft) {
    syncRestoreDraftButton();
    setStatus('Không tìm thấy bản nháp đã lưu.', 'warning');
    return;
  }

  if (draft.title && quizTitle) {
    quizTitle.value = draft.title;
    hasCustomQuizTitle = draft.title.trim() !== '' && draft.title.trim() !== 'Bài trắc nghiệm - DEC';
  }
  if (Number.isFinite(draft.questionCount) && questionCountInput) {
    questionCountInput.value = String(clampQuestionCount(draft.questionCount));
  }
  if (Number.isFinite(draft.timeLimit) && timeLimitInput) {
    timeLimitInput.value = String(clampTimeLimit(draft.timeLimit));
  }
  if (typeof draft.rawText === 'string' && rawInput) {
    rawInput.value = draft.rawText;
  }

  if (Array.isArray(draft.currentQuestions) && draft.currentQuestions.length > 0) {
    currentBranch = draft.currentBranch === 'ai' ? 'ai' : 'normalized';
    currentQuestions = draft.currentQuestions;
    fullBankQuestions = Array.isArray(draft.fullBankQuestions) && draft.fullBankQuestions.length >= draft.currentQuestions.length
      ? draft.fullBankQuestions
      : [...draft.currentQuestions];
    updatePreviewStatusHeader('Bản nháp đã lưu');
    renderQuestionsPreview({ scroll: false });
    setStatus(`Đã khôi phục bản nháp (${currentQuestions.length} câu hỏi).`, 'success');
  } else {
    setStatus('Đã khôi phục nội dung văn bản từ bản nháp.', 'info');
  }
}

function clearDraftStorage() {
  try {
    localStorage.removeItem(STORAGE_KEY_DRAFT);
  } catch {
    // Ignore
  }
  syncRestoreDraftButton();
}

function initEventListeners() {
  quizTitle?.addEventListener('input', () => {
    const val = quizTitle.value.trim();
    hasCustomQuizTitle = Boolean(val && val !== 'Bài trắc nghiệm - DEC');
  });

  // Toggle password visibility for API key inputs
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      const icon = btn.querySelector('i');
      if (icon) {
        icon.className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
      }
    });
  });

  const settingsKeyError = document.getElementById('settingsKeyError');
  const quotaKeyError = document.getElementById('quotaKeyError');

  function setModalKeyError(errorEl, message) {
    if (!errorEl) return;
    if (!message) {
      errorEl.textContent = '';
      errorEl.hidden = true;
      return;
    }
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  async function validateAndSaveApiKey({ inputEl, errorEl, saveBtn, allowEmpty }) {
    const clean = (inputEl?.value || '').trim();
    setModalKeyError(errorEl, '');

    if (!clean) {
      if (allowEmpty) {
        saveCustomApiKey('');
        return { ok: true, cleared: true };
      }
      setModalKeyError(errorEl, 'Vui lòng nhập Gemini API Key trước khi tiếp tục.');
      inputEl?.focus();
      return { ok: false };
    }

    if (clean.length < 20 || /\s/.test(clean) || !/^[\x21-\x7E]+$/.test(clean)) {
      setModalKeyError(errorEl, 'Định dạng API Key không hợp lệ (không chứa khoảng trắng, dấu tiếng Việt và tối thiểu 20 ký tự).');
      inputEl?.focus();
      return { ok: false };
    }

    const originalLabel = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Đang kiểm tra...';
    }

    try {
      const res = await fetch('/api/verify-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: clean })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.valid) {
        setModalKeyError(errorEl, data?.error || 'API Key không hợp lệ hoặc không thể xác thực.');
        inputEl?.focus();
        return { ok: false };
      }
      saveCustomApiKey(clean);
      return { ok: true, warning: data?.warning || '' };
    } catch {
      setModalKeyError(errorEl, 'Không thể kết nối máy chủ để kiểm tra API Key. Vui lòng thử lại.');
      return { ok: false };
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = originalLabel;
      }
    }
  }

  // Guide modal
  btnGuide?.addEventListener('click', () => {
    if (guideModal) guideModal.hidden = false;
  });
  btnCloseGuide?.addEventListener('click', () => {
    if (guideModal) guideModal.hidden = true;
  });
  guideModal?.addEventListener('click', (event) => {
    if (event.target === guideModal) {
      guideModal.hidden = true;
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && guideModal && !guideModal.hidden) {
      guideModal.hidden = true;
    }
  });

  // Settings modal
  btnSettings?.addEventListener('click', () => {
    customApiKeyInput.value = getCustomApiKey();
    setModalKeyError(settingsKeyError, '');
    settingsModal.hidden = false;
  });
  btnCloseSettings?.addEventListener('click', () => {
    setModalKeyError(settingsKeyError, '');
    settingsModal.hidden = true;
  });
  btnSaveSettings?.addEventListener('click', async () => {
    const result = await validateAndSaveApiKey({
      inputEl: customApiKeyInput,
      errorEl: settingsKeyError,
      saveBtn: btnSaveSettings,
      allowEmpty: true
    });
    if (!result.ok) return;
    settingsModal.hidden = true;
    if (result.cleared) {
      setStatus('Đã xóa khóa cá nhân. Hệ thống sẽ dùng khóa mặc định của máy chủ.', 'info');
    } else if (result.warning) {
      setStatus(result.warning, 'warning');
    } else {
      setStatus('Đã xác thực và lưu Gemini API Key vào trình duyệt.', 'success');
    }
  });

  // Quota Alert modal
  btnQuotaCancel?.addEventListener('click', () => {
    setModalKeyError(quotaKeyError, '');
    quotaAlertModal.hidden = true;
    pendingQuotaRetry = null;
  });
  btnQuotaSave?.addEventListener('click', async () => {
    const result = await validateAndSaveApiKey({
      inputEl: quotaApiKeyInput,
      errorEl: quotaKeyError,
      saveBtn: btnQuotaSave,
      allowEmpty: false
    });
    if (!result.ok) return;
    quotaAlertModal.hidden = true;
    setStatus('Đã xác thực API Key cá nhân. Đang tiếp tục tác vụ...', 'info');
    if (typeof pendingQuotaRetry === 'function') {
      const retryFn = pendingQuotaRetry;
      pendingQuotaRetry = null;
      await retryFn();
    }
  });

  // Cancel active AI task
  btnCancelAi?.addEventListener('click', () => {
    if (activeAbortController) {
      activeAbortController.abort();
    }
  });

  // Draft & Clear buttons
  btnSaveDraft?.addEventListener('click', handleSaveDraft);
  btnRestoreDraft?.addEventListener('click', handleRestoreDraft);
  btnClearText?.addEventListener('click', () => {
    clearDraftStorage();
    setStatus('Đã xóa bản nháp đã lưu.', 'info');
  });
  clearAllBtn?.addEventListener('click', () => {
    if (activeAbortController) activeAbortController.abort();
    rawInput.value = '';
    quizTitle.value = 'Bài trắc nghiệm - DEC';
    hasCustomQuizTitle = false;
    fullBankQuestions = [];
    currentQuestions = [];
    editingQuestionIndex = -1;
    previewPanel.hidden = true;
    questionsContainer.innerHTML = '';
    setStatus('Đã xóa toàn bộ nội dung trên màn hình (bản nháp vẫn được giữ).', 'info');
  });

  // Import file & Drag-Drop on textarea
  importBankBtn?.addEventListener('click', () => fileInput.click());
  fileInput?.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      handleFiles(e.target.files);
      fileInput.value = '';
    }
  });

  rawInput?.addEventListener('dragover', (e) => {
    e.preventDefault();
    rawInput.classList.add('dragover');
  });
  rawInput?.addEventListener('dragleave', () => rawInput.classList.remove('dragover'));
  rawInput?.addEventListener('drop', (e) => {
    e.preventDefault();
    rawInput.classList.remove('dragover');
    if (e.dataTransfer.files?.length) {
      handleFiles(e.dataTransfer.files);
    }
  });

  // Branch triggers
  btnScan?.addEventListener('click', () => handleScan());
  btnAiNormalize?.addEventListener('click', () => generateQuestionsWithAi(getQuestionCount(), false, 'normalize_exam'));
  btnAiTopUp?.addEventListener('click', handleAiTopUp);

  btnAiAccept?.addEventListener('click', () => {
    const nextCount = clampQuestionCount(aiConfirmQuestionInput?.value ?? getQuestionCount());
    const nextTime = clampTimeLimit(aiConfirmTimeInput?.value ?? getTimeLimitMinutes());
    if (questionCountInput) questionCountInput.value = String(nextCount);
    if (timeLimitInput) timeLimitInput.value = String(nextTime);
    saveDraftNow();
    aiConfirmModal.hidden = true;
    generateQuestionsWithAi(nextCount, false);
  });
  btnAiCancel?.addEventListener('click', () => {
    aiConfirmModal.hidden = true;
  });

  // Event delegation for Inline Quick-Edit on Preview List
  questionsContainer?.addEventListener('click', handlePreviewContainerClick);

  // Quiz actions
  btnPlayNow?.addEventListener('click', handlePlayNow);
  btnCloseRunner?.addEventListener('click', () => {
    quizRunnerOverlay.hidden = true;
    quizRunnerFrame.srcdoc = '';
  });
  btnDownloadHtml?.addEventListener('click', handleDownloadHtml);
  btnPublish?.addEventListener('click', handlePublish);
  btnClosePublishModal?.addEventListener('click', () => {
    publishModal.hidden = true;
  });
  btnCopyUrl?.addEventListener('click', async () => {
    publishedUrlInput.select();
    try {
      await navigator.clipboard.writeText(publishedUrlInput.value);
      setStatus('Đã sao chép link bài thi vào clipboard!', 'success');
      showToast('Đã sao chép link bài thi vào clipboard!', 'success');
    } catch {
      setStatus('Không thể tự động sao chép, hãy bấm Ctrl+C.', 'warning');
      showToast('Không thể tự động sao chép, hãy bấm Ctrl+C.', 'warning');
    }
  });
  btnRevokeUrl?.addEventListener('click', handleRevokePublishedQuiz);
  btnStatusAbort?.addEventListener('click', () => {
    if (activeAbortController) {
      btnStatusAbort.disabled = true;
      activeAbortController.abort();
    }
  });
  btnStatusClose?.addEventListener('click', () => {
    closeStatusAlert();
  });
  statusAlertModal?.addEventListener('click', (e) => {
    if (e.target === statusAlertModal && !isStatusTaskRunning) {
      closeStatusAlert();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && statusAlertModal && !statusAlertModal.hidden && !isStatusTaskRunning) {
      closeStatusAlert();
    }
  });
}

function isImageFile(file) {
  const name = (file?.name || '').toLowerCase();
  return /\.(png|jpe?g|webp)$/.test(name);
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  if (files.length === 1) {
    await handleFile(files[0]);
    return;
  }

  const imageFiles = files.filter(isImageFile);
  if (imageFiles.length === files.length) {
    await handleMultipleImagesOcr(imageFiles);
    return;
  }

  setStatus(`Hiện chỉ hỗ trợ gộp nhiều file ảnh cùng lúc; đang xử lý file đầu tiên: ${files[0].name}...`, 'warning');
  await handleFile(files[0]);
}

function syncQuizTitleFromFile(file) {
  if (!file || !quizTitle) return;
  const baseName = file.name.replace(/\.[^/.]+$/, '');
  if (!hasCustomQuizTitle || !quizTitle.value.trim() || quizTitle.value === 'Bài trắc nghiệm - DEC') {
    quizTitle.value = baseName;
  }
}

async function handleFile(file) {
  setStatus(`Đang đọc file ${file.name}...`, 'info');
  const name = file.name.toLowerCase();

  syncQuizTitleFromFile(file);

  try {
    if (name.endsWith('.docx')) {
      setBusyState(true);
      const parsedDocx = await parseDocxFile(file).finally(() => setBusyState(false));
      const text = typeof parsedDocx === 'string' ? parsedDocx : parsedDocx.text;
      const markedText = typeof parsedDocx === 'string' ? parsedDocx : parsedDocx.markedText;
      rawInput.value = text;
      setStatus('Đã bóc tách văn bản từ Word. Đang phân tích...', 'info');
      handleScan(markedText);
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) {
      setBusyState(true);
      const { rows, text, sheets } = await parseXlsxFile(file).finally(() => setBusyState(false));
      const sheetList = sheets && sheets.length ? sheets : [{ name: 'Sheet1', rows }];
      const res = scanQuestionsFromExcelSheets(sheetList);
      rawInput.value = res.rows
        ? res.rows.map((r) => r.join('\t')).join('\n')
        : text;

      if (res.hasStructure && res.questions.length > 0) {
        const formatLabel = name.endsWith('.csv') ? 'CSV' : 'Excel';
        const label = res.skippedCount > 0
          ? `${formatLabel} (bỏ qua ${res.skippedCount} dòng thiếu/sai đáp án)`
          : formatLabel;
        applyNormalizedBank(res.questions, label);
        if (res.skippedCount > 0) {
          setStatus(`Đã nhận diện ${res.questions.length} câu hợp lệ (bỏ qua ${res.skippedCount} dòng thiếu hoặc sai đáp án).`, 'warning');
        }
      } else if (res.needsLlmMapping) {
        await handleExcelLlmMapping(res);
      } else {
        handleScan();
      }
    } else if (name.endsWith('.txt') || name.endsWith('.json') || name.endsWith('.jsonl')) {
      const text = await readFileAsText(file);
      rawInput.value = text;
      handleScan();
    } else if (name.endsWith('.pdf')) {
      await handlePdfOcr(file);
    } else if (isImageFile(file)) {
      await handleImageOcr(file);
    } else {
      setStatus('Định dạng file không được hỗ trợ.', 'error');
    }
  } catch (err) {
    setStatus(err.message || 'Lỗi khi xử lý file.', 'error');
  }
}

async function handleExcelLlmMapping(excelScanResult) {
  const runMapping = async () => {
    const controller = beginAbortableTask();
    setStatus('Bảng Excel chưa rõ tiêu đề cột. Đang dùng AI nhận diện cấu trúc cột...', 'info');
    showProgressAlert({
      title: 'Đang phân tích cấu trúc Excel',
      message: 'Bảng Excel chưa rõ tiêu đề cột. Đang dùng AI nhận diện cấu trúc cột...',
      indeterminate: true,
      label: 'Đang xử lý bằng AI',
      canAbort: true
    });
    try {
      const response = await fetch('/api/map-schema', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          sampleRows: excelScanResult.sampleRows,
          sheetName: excelScanResult.sheetName || '',
          customApiKey: getCustomApiKey()
        })
      });

      const data = await response.json().catch(() => ({}));
      if (handleQuotaErrorIfNeeded(response.status, data, runMapping)) {
        return;
      }

      if (!response.ok || data.error) {
        const msg = data.error || 'Không thể dùng AI nhận diện cột Excel. Chuyển sang quét văn bản.';
        setStatus(msg, 'warning');
        finishProgressAlert({ title: 'Chuyển sang quét văn bản', message: msg, type: 'warning' });
        handleScan();
        return;
      }

      const schema = data.schema;
      if (schema && schema.isQuestionTable) {
        const mapped = extractQuestionsBySchema(excelScanResult.rows, schema);
        if (mapped.hasStructure && mapped.questions.length > 0) {
          const label = mapped.skippedCount > 0
            ? `Excel AI-Map (bỏ qua ${mapped.skippedCount} dòng thiếu/sai đáp án)`
            : 'Excel AI-Map';
          applyNormalizedBank(mapped.questions, label);
          if (mapped.skippedCount > 0) {
            const msg = `AI đã ánh xạ cột: ${mapped.questions.length} câu hợp lệ (bỏ qua ${mapped.skippedCount} dòng lỗi).`;
            setStatus(msg, 'warning');
            finishProgressAlert({ title: 'Ánh xạ hoàn tất (có dòng lỗi)', message: msg, type: 'warning' });
          } else {
            finishProgressAlert({
              title: 'Ánh xạ Excel thành công',
              message: `Đã nhận diện ${mapped.questions.length} câu hỏi hợp lệ.`,
              type: 'success',
              autoCloseMs: 1400
            });
          }
          return;
        }
      }

      closeStatusAlert();
      handleScan();
    } catch (err) {
      if (err.name === 'AbortError') {
        const msg = 'Đã hủy tác vụ nhận diện cột Excel.';
        setStatus(msg, 'warning');
        finishProgressAlert({ title: 'Đã dừng xử lý', message: msg, type: 'warning' });
        return;
      }
      const msg = err.message || 'Lỗi khi nhận diện cấu trúc bảng Excel.';
      setStatus(msg, 'warning');
      finishProgressAlert({ title: 'Lỗi nhận diện Excel', message: msg, type: 'warning' });
      handleScan();
    } finally {
      endAbortableTask(controller);
    }
  };

  await runMapping();
}

async function handleImageOcr(file) {
  await handleMultipleImagesOcr([file]);
}

async function handleMultipleImagesOcr(files) {
  if (!files || files.length === 0) return;

  syncQuizTitleFromFile(files[0]);

  const collected = [];
  let imgIdx = 0;

  const runBatchOcr = async () => {
    const controller = beginAbortableTask();
    showProgressAlert({
      title: 'Đang bóc tách câu hỏi từ ảnh',
      message: `Chuẩn bị xử lý ${files.length} ảnh...`,
      percent: 0,
      label: `Ảnh 0/${files.length}`,
      canAbort: true
    });
    try {
      while (imgIdx < files.length) {
        const file = files[imgIdx];
        const msg = `Đang nén và bóc tách ảnh ${imgIdx + 1}/${files.length} (${file.name})...`;
        setStatus(msg, 'info');
        updateProgressAlert({
          message: msg,
          percent: Math.round((imgIdx / files.length) * 100),
          label: `Ảnh ${imgIdx + 1}/${files.length}`
        });
        const { dataUrl, mimeType } = await prepareImageForOcr(file);

        const res = await fetch('/api/ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            imageBase64: dataUrl,
            mimeType,
            customApiKey: getCustomApiKey()
          })
        });

        const data = await res.json().catch(() => ({}));
        if (handleQuotaErrorIfNeeded(res.status, data, runBatchOcr)) return;

        if (!res.ok || data.error) {
          throw new Error(data.error || `Lỗi xử lý OCR ở ảnh ${file.name}.`);
        }

        if (Array.isArray(data.questions) && data.questions.length > 0) {
          collected.push(...data.questions);
          rawInput.value = JSON.stringify(collected, null, 2);
          applyNormalizedBank(collected, files.length > 1 ? `Gemini Vision OCR (${imgIdx + 1}/${files.length} ảnh)` : 'Gemini Vision OCR');
        }
        imgIdx += 1;
        updateProgressAlert({
          percent: Math.round((imgIdx / files.length) * 100),
          label: `Ảnh ${imgIdx}/${files.length}`
        });
      }

      if (collected.length === 0) {
        const msg = 'Không tìm thấy câu hỏi trắc nghiệm trong ảnh đã chọn.';
        setStatus(msg, 'error');
        finishProgressAlert({ title: 'Không tìm thấy câu hỏi', message: msg, type: 'error' });
      } else {
        finishProgressAlert({
          title: 'Bóc tách ảnh hoàn tất!',
          message: `Đã nhận diện ${collected.length} câu hỏi từ ${files.length} ảnh.`,
          type: 'success',
          autoCloseMs: 1500
        });
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        const note = collected.length > 0 ? ` Đã giữ lại ${collected.length} câu đã bóc tách.` : '';
        const msg = `Đã dừng xử lý OCR hình ảnh.${note}`;
        setStatus(msg, 'warning');
        finishProgressAlert({ title: 'Đã dừng xử lý OCR', message: msg, type: 'warning' });
        return;
      }
      const savedNote = collected.length > 0 ? ` (đã giữ lại ${collected.length} câu từ các ảnh trước)` : '';
      const msg = `${err.message || 'Lỗi OCR.'}${savedNote}`;
      setStatus(msg, 'error');
      finishProgressAlert({ title: 'Lỗi xử lý OCR ảnh', message: msg, type: 'error' });
    } finally {
      endAbortableTask(controller);
    }
  };

  await runBatchOcr();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target?.result || '');
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu file PDF.'));
    reader.readAsDataURL(file);
  });
}

async function handlePdfOcr(file) {
  if (file.size > MAX_PDF_BYTES) {
    const msg = 'File PDF vượt quá giới hạn 10MB. Vui lòng tách bớt trang hoặc chụp ảnh đề.';
    setStatus(msg, 'error');
    showBlockingAlert({ title: 'File PDF quá lớn', message: msg, type: 'error' });
    return;
  }

  setStatus(`Đang đọc file PDF ${file.name}...`, 'info');
  showProgressAlert({
    title: 'Đang bóc tách file PDF',
    message: `Đang đọc file PDF ${file.name}...`,
    indeterminate: true,
    label: 'Đang tải & phân tích PDF',
    canAbort: true
  });
  const dataUrl = await readFileAsDataUrl(file);

  const runPdfOcr = async () => {
    const controller = beginAbortableTask();
    const waitMsg = `Đang gửi PDF (${file.name}) lên Gemini AI để bóc tách câu hỏi...`;
    setStatus(waitMsg, 'info');
    updateProgressAlert({ message: waitMsg, indeterminate: true, label: 'Đang xử lý bằng AI' });
    try {
      const res = await fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          imageBase64: dataUrl,
          mimeType: 'application/pdf',
          customApiKey: getCustomApiKey()
        })
      });
      const data = await res.json().catch(() => ({}));
      if (handleQuotaErrorIfNeeded(res.status, data, runPdfOcr)) return;

      if (!res.ok || data.error) {
        throw new Error(data.error || 'Lỗi xử lý bóc tách PDF.');
      }

      if (Array.isArray(data.questions) && data.questions.length > 0) {
        rawInput.value = JSON.stringify(data.questions, null, 2);
        applyNormalizedBank(data.questions, 'Gemini PDF OCR');
        finishProgressAlert({
          title: 'Bóc tách PDF hoàn tất!',
          message: `Đã nhận diện ${data.questions.length} câu hỏi từ ${file.name}.`,
          type: 'success',
          autoCloseMs: 1500
        });
      } else {
        const msg = 'Không tìm thấy câu hỏi trắc nghiệm trong file PDF.';
        setStatus(msg, 'error');
        finishProgressAlert({ title: 'Không tìm thấy câu hỏi', message: msg, type: 'error' });
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        const msg = 'Đã dừng xử lý file PDF.';
        setStatus(msg, 'warning');
        finishProgressAlert({ title: 'Đã dừng xử lý PDF', message: msg, type: 'warning' });
        return;
      }
      const msg = err.message || 'Lỗi bóc tách PDF.';
      setStatus(msg, 'error');
      finishProgressAlert({ title: 'Lỗi bóc tách PDF', message: msg, type: 'error' });
    } finally {
      endAbortableTask(controller);
    }
  };

  await runPdfOcr();
}

async function handleScan(overrideSourceText = null) {
  const sourceText = typeof overrideSourceText === 'string' ? overrideSourceText : rawInput.value;
  const text = sourceText.trim();
  if (!text) {
    setStatus('Vui lòng nhập dữ liệu hoặc tải file trước khi tạo đề.', 'error');
    return;
  }

  const targetN = getQuestionCount();
  const result = scanQuestionsFromText(text);
  if (result.hasStructure && result.questions.length > 0) {
    applyNormalizedBank(result.questions, 'Dữ liệu chuẩn hóa');
    if (currentQuestions.length < targetN) {
      await handleAiTopUp();
    }
  } else {
    await generateQuestionsWithAi(targetN, false);
  }
}

function applyNormalizedBank(questions, sourceLabel) {
  editingQuestionIndex = -1;
  fullBankQuestions = [...questions];
  currentBranch = 'normalized';
  const targetN = getQuestionCount();

  if (fullBankQuestions.length > targetN) {
    currentQuestions = sampleRandomQuestions(fullBankQuestions, targetN);
  } else {
    currentQuestions = [...fullBankQuestions];
  }

  updatePreviewStatusHeader(sourceLabel);
  renderQuestionsPreview();
  saveDraftNow();
}

function updatePreviewStatusHeader(sourceLabel = 'Ngân hàng hiện tại') {
  const targetN = getQuestionCount();
  const missingCount = countMissingAnswers(currentQuestions);
  const bankTotal = fullBankQuestions.length;
  const bankMissing = countMissingAnswers(fullBankQuestions);
  const bankValid = Math.max(0, bankTotal - bankMissing);
  const validation = validateQuestionBank(currentQuestions);
  const confidence = assessScanConfidence(currentQuestions, validation);

  if (btnAiNormalize) {
    btnAiNormalize.hidden = !(currentBranch === 'normalized' && confidence.needsAiAssist && rawInput.value.trim());
  }

  if (currentBranch === 'normalized' && currentQuestions.length < targetN) {
    btnAiTopUp.hidden = false;
    topUpTargetSpan.textContent = String(targetN);
  } else {
    btnAiTopUp.hidden = true;
  }

  const warnNote = validation.affectedCount > 0
    ? ` ⚠️ ${validation.affectedCount} câu có cảnh báo logic (xem thẻ bên dưới).`
    : '';

  const missingNote = missingCount > 0
    ? ` ⚠️ Còn ${missingCount} câu chưa rõ đáp án đúng — hãy bấm trực tiếp vào phương án đúng bên dưới.`
    : ' Bấm vào phương án bất kỳ để đổi đáp án đúng hoặc bấm Sửa/Xóa.';

  const bankValidNote = bankMissing > 0
    ? ` (ngân hàng có ${bankValid}/${bankTotal} câu hợp lệ)`
    : '';

  if (bankTotal > currentQuestions.length) {
    previewSubtitle.textContent = `${sourceLabel}: Lấy ngẫu nhiên ${currentQuestions.length}/${bankTotal} câu${bankValidNote}.${missingNote}${warnNote}`;
  } else {
    previewSubtitle.textContent = `${sourceLabel}: ${currentQuestions.length} câu hỏi.${missingNote}${warnNote}`;
  }

  if (missingCount > 0) {
    const msg = `Đã nhận diện ${currentQuestions.length} câu, nhưng còn ${missingCount} câu thiếu đáp án đúng. Vui lòng bấm chọn đáp án đúng trên thẻ câu hỏi!`;
    setStatus(msg, 'warning');
    showToast(msg, 'warning', 4500);
  } else if (validation.affectedCount > 0) {
    const msg = `Đã nhận diện ${currentQuestions.length} câu (có ${validation.affectedCount} câu cần lưu ý về logic/trùng lặp).`;
    setStatus(msg, 'warning');
    showToast(msg, 'warning', 4000);
  } else if (currentBranch === 'normalized' && currentQuestions.length < targetN) {
    const msg = `Đã nhận diện ${currentQuestions.length} câu (ít hơn mục tiêu ${targetN} câu).`;
    setStatus(msg, 'warning');
    showToast(msg, 'warning', 3800);
  } else {
    const skippedNote = bankTotal > currentQuestions.length && bankMissing > 0
      ? ` (đã ưu tiên bỏ qua ${bankMissing} câu thiếu đáp án trong ngân hàng)`
      : '';
    const msg = `Sẵn sàng ${currentQuestions.length} câu hỏi hợp lệ${skippedNote}.`;
    setStatus(msg, 'success');
    showToast(msg, 'success');
  }
}

async function handleAiTopUp() {
  const targetN = getQuestionCount();
  const missing = targetN - currentQuestions.length;
  if (missing <= 0) {
    btnAiTopUp.hidden = true;
    return;
  }
  await generateQuestionsWithAi(missing, true);
}

async function generateQuestionsWithAi(totalNeeded, isTopUp = false, mode = 'generate') {
  const text = rawInput.value.trim();
  if (!text) {
    setStatus('Chưa có văn bản nguồn để AI tạo câu hỏi.', 'error');
    return;
  }

  editingQuestionIndex = -1;
  const needed = Math.max(1, Math.min(QUESTION_MAX, Number(totalNeeded) || getQuestionCount()));
  const batches = [];
  let remaining = needed;
  while (remaining > 0) {
    const chunk = Math.min(AI_BATCH_SIZE, remaining);
    batches.push(chunk);
    remaining -= chunk;
  }

  const baseCount = isTopUp ? currentQuestions.length : 0;
  const totalGoal = baseCount + needed;
  const collected = isTopUp ? [...currentQuestions] : [];
  const textChunks = splitTextIntoAiChunks(text, AI_MAX_INPUT_CHARS);
  const isLongText = textChunks.length > 1;
  let batchIdx = 0;
  let topUpRetries = 0;
  const MAX_TOPUP_RETRIES = 2;

  const commitCollectedProgress = (subtitleText) => {
    if (collected.length === 0) return;
    currentBranch = 'ai';
    currentQuestions = [...collected];
    fullBankQuestions = [...collected];
    if (btnAiNormalize) btnAiNormalize.hidden = true;
    btnAiTopUp.hidden = collected.length >= getQuestionCount();
    previewSubtitle.textContent = subtitleText;
    renderQuestionsPreview({ scroll: batchIdx === 0 });
    saveDraftNow();
  };

  const runFromCurrentBatch = async () => {
    const controller = beginAbortableTask();
    const initialPct = Math.round((collected.length / totalGoal) * 100);
    showProgressAlert({
      title: isTopUp
        ? 'AI đang bổ sung câu hỏi'
        : (mode === 'normalize_exam' ? 'AI đang chuẩn hóa & giải đề thi' : 'AI đang tạo bộ câu hỏi'),
      message: `Đang khởi tạo ${batches.length} đợt xử lý (${collected.length}/${totalGoal} câu)...`,
      percent: initialPct,
      label: `${collected.length}/${totalGoal} câu`,
      canAbort: true
    });
    try {
      while (batchIdx < batches.length) {
        const batchCount = batches[batchIdx];
        const batchText = !isLongText
          ? text
          : (batches.length > 1
            ? textChunks[batchIdx % textChunks.length]
            : buildRepresentativeAiExcerpt(text, AI_MAX_INPUT_CHARS));
        const chunkNote = isLongText && batches.length > 1
          ? ` [Phần ${(batchIdx % textChunks.length) + 1}/${textChunks.length}]`
          : '';

        const stepMsg = `Đang gọi AI sinh đợt ${batchIdx + 1}/${batches.length}${chunkNote} (${collected.length}/${totalGoal} câu)...`;
        setStatus(stepMsg, 'info');
        updateProgressAlert({
          message: stepMsg,
          percent: Math.round((collected.length / totalGoal) * 100),
          label: `Đợt ${batchIdx + 1}/${batches.length} • ${collected.length}/${totalGoal} câu`
        });

        const res = await fetch('/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text: batchText,
            questionCount: batchCount,
            customApiKey: getCustomApiKey(),
            topic: quizTitle.value.trim(),
            existingQuestions: collected.map((item) => item.q),
            mode
          })
        });

        const data = await res.json().catch(() => ({}));
        if (handleQuotaErrorIfNeeded(res.status, data, runFromCurrentBatch)) {
          return;
        }

        if (!res.ok || data.error) {
          throw new Error(data.error || 'Lỗi sinh câu hỏi AI.');
        }

        if (Array.isArray(data.questions) && data.questions.length > 0) {
          const remainingNeeded = totalGoal - collected.length;
          const accepted = remainingNeeded > 0 ? data.questions.slice(0, remainingNeeded) : [];
          collected.push(...accepted);
          batchIdx += 1;

          if (batchIdx >= batches.length && collected.length < totalGoal && topUpRetries < MAX_TOPUP_RETRIES) {
            topUpRetries += 1;
            batches.push(Math.min(AI_BATCH_SIZE, totalGoal - collected.length));
          }

          commitCollectedProgress(
            `AI đã sinh ${collected.length}/${totalGoal} câu hỏi chuẩn DEC kèm giải thích.`
          );
          updateProgressAlert({
            percent: Math.round((collected.length / totalGoal) * 100),
            label: `${collected.length}/${totalGoal} câu`
          });
        } else {
          throw new Error('AI không trả về câu hỏi hợp lệ ở đợt này.');
        }
      }

      updatePreviewStatusHeader('Gemini AI');
      const longNote = isLongText
        ? (batches.length > 1
          ? ` (Đã phân bổ nội dung qua ${textChunks.length} phần của tài liệu dài).`
          : ' (Đã trích mẫu đầu–giữa–cuối từ tài liệu dài >15.000 ký tự).')
        : '';
      const doneMsg = `Hoàn tất! Đã tạo ${collected.length} câu hỏi kèm giải thích.${longNote}`;
      setStatus(doneMsg, 'success');
      finishProgressAlert({
        title: 'Tạo câu hỏi hoàn tất!',
        message: doneMsg,
        type: 'success',
        autoCloseMs: 1500
      });
    } catch (err) {
      if (err.name === 'AbortError') {
        const abortMsg = collected.length > 0
          ? `Đã dừng theo yêu cầu. Giữ lại ${collected.length} câu hỏi đã tạo.`
          : 'Đã dừng gọi AI.';
        setStatus(abortMsg, 'warning');
        finishProgressAlert({
          title: 'Đã dừng tạo câu hỏi',
          message: abortMsg,
          type: 'warning'
        });
        return;
      }
      const savedNote = collected.length > 0 ? ` (đã giữ lại ${collected.length} câu ở các đợt trước)` : '';
      const errMsg = `${err.message || 'Lỗi khi gọi AI.'}${savedNote}`;
      setStatus(errMsg, 'error');
      finishProgressAlert({
        title: 'Lỗi khi gọi AI',
        message: errMsg,
        type: 'error'
      });
    } finally {
      endAbortableTask(controller);
    }
  };

  await runFromCurrentBatch();
}

function handleQuotaErrorIfNeeded(status, data, retryFn) {
  if (status === 429 && data?.code === 'SERVER_QUOTA_EXCEEDED') {
    closeStatusAlert();
    pendingQuotaRetry = retryFn;
    quotaApiKeyInput.value = getCustomApiKey();
    quotaAlertModal.hidden = false;
    setStatus('Hạn mức máy chủ đã hết. Vui lòng nhập API Key cá nhân.', 'warning');
    return true;
  }
  return false;
}

function renderQuestionsPreview(options = {}) {
  const shouldScroll = options.scroll !== false;
  questionCountBadge.textContent = String(currentQuestions.length);
  questionsContainer.innerHTML = '';
  const { warningsByIndex } = validateQuestionBank(currentQuestions);

  currentQuestions.forEach((q, qIdx) => {
    const answered = isQuestionAnswered(q);
    const cardWarnings = warningsByIndex.get(qIdx) || [];
    const card = document.createElement('div');
    card.className = answered ? 'qq-question-card' : 'qq-question-card is-missing-answer';
    card.dataset.qIndex = String(qIdx);

    if (editingQuestionIndex === qIdx) {
      card.innerHTML = buildInlineEditCardHtml(q, qIdx);
      questionsContainer.appendChild(card);
      return;
    }

    let optionsHtml = '';
    (q.a || []).forEach((opt, optIdx) => {
      const isCorrect = opt.correct ? 'is-correct' : '';
      const checkIcon = opt.correct ? '<i class="fa-solid fa-check" aria-hidden="true"></i>' : '';
      const letter = String.fromCharCode(65 + optIdx);
      optionsHtml += `
        <button type="button" class="qq-option-pill ${isCorrect}" data-action="pick-correct" data-q-index="${qIdx}" data-opt-index="${optIdx}" title="Bấm để đặt ${letter} làm đáp án đúng">
          <span><b>${letter}.</b> ${escapeHtml(opt.text)}</span>
          ${checkIcon}
        </button>
      `;
    });

    const missingBanner = answered
      ? ''
      : '<div class="qq-missing-badge"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Chưa có đáp án đúng — bấm chọn 1 phương án bên dưới</div>';

    const warningBanner = cardWarnings.length > 0
      ? `<div class="qq-warn-badge"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i> ${cardWarnings.map((w) => escapeHtml(w)).join(' • ')}</div>`
      : '';

    const correctExp = q.a?.find((opt) => opt.correct)?.explanation || '';
    card.innerHTML = `
      <div class="qq-card-topbar">
        <div class="qq-q-title">Câu ${qIdx + 1}: ${escapeHtml(q.q)}</div>
        <div class="qq-card-tools">
          <button type="button" class="btn ghost qq-tool-btn" data-action="edit-q" data-q-index="${qIdx}" title="Sửa câu hỏi này">
            <i class="fa-solid fa-pen" aria-hidden="true"></i> Sửa
          </button>
          <button type="button" class="btn ghost qq-tool-btn qq-tool-danger" data-action="delete-q" data-q-index="${qIdx}" title="Xóa câu hỏi này">
            <i class="fa-solid fa-trash" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      ${missingBanner}
      ${warningBanner}
      <div class="qq-options-grid">${optionsHtml}</div>
      ${correctExp ? `<div class="qq-explanation-box">💡 <b>Giải thích:</b> ${escapeHtml(correctExp)}</div>` : ''}
    `;

    questionsContainer.appendChild(card);
  });

  previewPanel.hidden = currentQuestions.length === 0;
  if (shouldScroll && !previewPanel.hidden) {
    previewPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function buildInlineEditCardHtml(q, qIdx) {
  const opts = Array.isArray(q.a) ? q.a : [];
  const correctExp = opts.find((o) => o.correct)?.explanation || '';

  const optInputsHtml = opts.map((opt, optIdx) => {
    const letter = String.fromCharCode(65 + optIdx);
    const checked = opt.correct ? 'checked' : '';
    return `
      <div class="qq-edit-opt-row">
        <label class="qq-edit-radio-label" title="Chọn ${letter} là đáp án đúng">
          <input type="radio" name="qq-edit-correct-${qIdx}" value="${optIdx}" ${checked} />
          <span>${letter}</span>
        </label>
        <input type="text" class="qq-edit-opt-input" data-opt-input="${optIdx}" value="${escapeHtml(opt.text)}" placeholder="Nội dung phương án ${letter}" />
      </div>
    `;
  }).join('');

  return `
    <div class="qq-edit-form">
      <label class="qq-edit-label">Nội dung Câu ${qIdx + 1}:</label>
      <textarea class="qq-edit-q-input" rows="2">${escapeHtml(q.q)}</textarea>
      <label class="qq-edit-label">Phương án &amp; Đáp án đúng (tích tròn ở đầu dòng):</label>
      <div class="qq-edit-opts-list">${optInputsHtml}</div>
      <label class="qq-edit-label">Giải thích đáp án đúng (tùy chọn):</label>
      <input type="text" class="qq-edit-exp-input" value="${escapeHtml(correctExp)}" placeholder="Nhập giải thích ngắn gọn..." />
      <div class="qq-edit-actions">
        <button type="button" class="btn ghost qq-mini-btn" data-action="cancel-edit" data-q-index="${qIdx}">Hủy</button>
        <button type="button" class="btn primary qq-mini-btn" data-action="save-edit" data-q-index="${qIdx}">Lưu câu ${qIdx + 1}</button>
      </div>
    </div>
  `;
}

function handlePreviewContainerClick(event) {
  const actionEl = event.target.closest('[data-action]');
  if (!actionEl) return;

  const action = actionEl.dataset.action;
  const qIdx = Number(actionEl.dataset.qIndex);
  if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= currentQuestions.length) return;

  if (action === 'pick-correct') {
    const optIdx = Number(actionEl.dataset.optIndex);
    const targetQ = currentQuestions[qIdx];
    if (!targetQ || !Array.isArray(targetQ.a) || !targetQ.a[optIdx]) return;

    const prevExp = targetQ.a.find((o) => o.correct)?.explanation || '';
    targetQ.a = targetQ.a.map((opt, idx) => ({
      text: opt.text,
      ...(idx === optIdx ? { correct: true } : {}),
      explanation: idx === optIdx ? (opt.explanation || prevExp) : opt.explanation
    }));
    delete targetQ.missingAnswer;
    delete targetQ.multipleCorrect;

    updatePreviewStatusHeader();
    renderQuestionsPreview({ scroll: false });
    saveDraftNow();
    return;
  }

  if (action === 'edit-q') {
    editingQuestionIndex = qIdx;
    renderQuestionsPreview({ scroll: false });
    return;
  }

  if (action === 'cancel-edit') {
    editingQuestionIndex = -1;
    renderQuestionsPreview({ scroll: false });
    return;
  }

  if (action === 'save-edit') {
    const card = actionEl.closest('.qq-question-card');
    if (!card) return;
    const qInput = card.querySelector('.qq-edit-q-input');
    const expInput = card.querySelector('.qq-edit-exp-input');
    const checkedRadio = card.querySelector(`input[name="qq-edit-correct-${qIdx}"]:checked`);
    const optInputs = Array.from(card.querySelectorAll('[data-opt-input]'));

    const newQText = (qInput?.value || '').trim();
    if (!newQText) {
      setStatus('Nội dung câu hỏi không được để trống.', 'error');
      qInput?.focus();
      return;
    }

    const selectedCorrectIdx = checkedRadio ? Number(checkedRadio.value) : -1;
    if (selectedCorrectIdx >= 0 && !optInputs[selectedCorrectIdx]?.value.trim()) {
      setStatus('Phương án được chọn làm đáp án đúng không được để trống.', 'error');
      optInputs[selectedCorrectIdx]?.focus();
      return;
    }

    const newExplanation = (expInput?.value || '').trim();
    const prevOpts = currentQuestions[qIdx].a || [];

    const updatedOpts = [];
    let finalCorrectIdx = -1;

    optInputs.forEach((input, idx) => {
      const val = input.value.trim();
      if (!val) return;
      const isSelected = idx === selectedCorrectIdx;
      if (isSelected) finalCorrectIdx = updatedOpts.length;
      updatedOpts.push({
        text: val,
        explanation: isSelected ? newExplanation : (prevOpts[idx]?.explanation || '')
      });
    });

    if (updatedOpts.length < 2) {
      setStatus('Mỗi câu hỏi cần ít nhất 2 phương án trả lời.', 'error');
      return;
    }

    if (finalCorrectIdx >= 0) {
      updatedOpts[finalCorrectIdx].correct = true;
    }

    currentQuestions[qIdx] = {
      q: newQText,
      a: updatedOpts,
      ...(finalCorrectIdx === -1 ? { missingAnswer: true } : {})
    };
    editingQuestionIndex = -1;
    updatePreviewStatusHeader();
    renderQuestionsPreview({ scroll: false });
    saveDraftNow();
    setStatus(`Đã cập nhật Câu ${qIdx + 1}.`, 'success');
    return;
  }

  if (action === 'delete-q') {
    currentQuestions.splice(qIdx, 1);
    if (editingQuestionIndex === qIdx) {
      editingQuestionIndex = -1;
    } else if (editingQuestionIndex > qIdx) {
      editingQuestionIndex -= 1;
    }

    if (currentQuestions.length === 0) {
      previewPanel.hidden = true;
      questionsContainer.innerHTML = '';
      saveDraftNow();
      setStatus('Đã xóa hết câu hỏi trong danh sách xem trước.', 'info');
      return;
    }

    updatePreviewStatusHeader();
    renderQuestionsPreview({ scroll: false });
    saveDraftNow();
  }
}

function validateQuestionsReadyForOutput() {
  if (!currentQuestions.length) {
    setStatus('Chưa có câu hỏi nào trong đề.', 'error');
    return false;
  }

  const firstMissingIdx = currentQuestions.findIndex((q) => !isQuestionAnswered(q));
  if (firstMissingIdx !== -1) {
    const missingTotal = countMissingAnswers(currentQuestions);
    setStatus(
      `Còn ${missingTotal} câu chưa có đáp án đúng (bắt đầu từ Câu ${firstMissingIdx + 1}). Hãy bấm chọn phương án đúng trên danh sách xem trước!`,
      'error'
    );
    const missingCard = questionsContainer.querySelector(`[data-q-index="${firstMissingIdx}"]`);
    missingCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return false;
  }

  return true;
}

async function handlePlayNow() {
  if (!validateQuestionsReadyForOutput()) return;

  try {
    const title = quizTitle.value.trim() || 'DEC Quiz';
    const timeLimitMinutes = getTimeLimitMinutes();
    const html = await buildStandaloneQuizHtml(title, currentQuestions, { timeLimitMinutes, freshSession: true });
    quizRunnerFrame.srcdoc = html;
    quizRunnerOverlay.hidden = false;
  } catch (err) {
    setStatus(err.message || 'Không thể mở giao diện làm bài.', 'error');
  }
}

async function handleDownloadHtml() {
  if (!validateQuestionsReadyForOutput()) return;

  setStatus('Đang đóng gói file HTML offline...', 'info');
  try {
    const title = quizTitle.value.trim() || 'DEC Quiz';
    const timeLimitMinutes = getTimeLimitMinutes();
    const html = await buildStandaloneQuizHtml(title, currentQuestions, { timeLimitMinutes });

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFilename(title)}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setStatus('Đã tải bài thi HTML (offline 100%) về máy!', 'success');
    showToast('Đã tải bài thi HTML (offline 100%) về máy!', 'success');
  } catch (err) {
    const msg = err.message || 'Lỗi khi đóng gói HTML.';
    setStatus(msg, 'error');
    showToast(msg, 'error');
  }
}

async function computeQuizPublishSignature(title, timeLimitMinutes, questions) {
  const canonical = JSON.stringify({ title, timeLimitMinutes, questions });
  const encoded = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function getCachedPublish() {
  if (lastPublishedCache) return lastPublishedCache;
  try {
    const raw = localStorage.getItem(LAST_PUBLISH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.signature && parsed.url && parsed.id) {
      lastPublishedCache = parsed;
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function saveCachedPublish(record) {
  lastPublishedCache = record || null;
  try {
    if (record) {
      localStorage.setItem(LAST_PUBLISH_STORAGE_KEY, JSON.stringify(record));
    } else {
      localStorage.removeItem(LAST_PUBLISH_STORAGE_KEY);
    }
  } catch {
    // Bỏ qua nếu localStorage bị khóa
  }
}

function openPublishModal(record) {
  publishedUrlInput.value = record.url;
  btnOpenQuiz.href = record.url;
  if (btnRevokeUrl) {
    btnRevokeUrl.hidden = !record.deleteToken;
  }
  publishModal.hidden = false;
}

async function handleRevokePublishedQuiz() {
  const cached = getCachedPublish();
  if (!cached?.id || !cached?.deleteToken) {
    setStatus('Không tìm thấy mã thu hồi cho bài thi này.', 'warning');
    return;
  }

  if (btnRevokeUrl) btnRevokeUrl.disabled = true;
  try {
    const res = await fetch('/api/publish', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: cached.id,
        deleteToken: cached.deleteToken
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 404) {
      throw new Error(data.error || 'Không thể thu hồi link bài thi.');
    }

    saveCachedPublish(null);
    publishModal.hidden = true;
    setStatus('Đã thu hồi và xóa link bài thi khỏi hệ thống.', 'success');
    showToast('Đã thu hồi và xóa link bài thi khỏi hệ thống.', 'success');
  } catch (err) {
    setStatus(err.message || 'Lỗi khi thu hồi link.', 'error');
    showToast(err.message || 'Lỗi khi thu hồi link.', 'error');
  } finally {
    if (btnRevokeUrl) btnRevokeUrl.disabled = false;
  }
}

async function handlePublish() {
  if (!validateQuestionsReadyForOutput()) return;

  const title = quizTitle.value.trim() || 'DEC Quiz';
  const timeLimitMinutes = getTimeLimitMinutes();
  const signature = await computeQuizPublishSignature(title, timeLimitMinutes, currentQuestions);
  const cached = getCachedPublish();

  if (cached && cached.signature === signature && cached.url) {
    openPublishModal(cached);
    setStatus('Đã mở lại link chia sẻ hiện có (nội dung chưa thay đổi).', 'info');
    showToast('Đã mở lại link chia sẻ hiện có.', 'info');
    return;
  }

  setStatus('Đang xuất bản bài thi lên Cloudflare...', 'info');
  setBusyState(true);
  showProgressAlert({
    title: 'Đang xuất bản bài thi',
    message: 'Đang lưu dữ liệu đề thi lên Cloudflare KV...',
    indeterminate: true,
    label: 'Đang tạo đường dẫn chia sẻ',
    canAbort: false
  });
  try {
    const turnstileToken = typeof window.turnstile?.getResponse === 'function'
      ? window.turnstile.getResponse()
      : undefined;

    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        timeLimitMinutes,
        questions: currentQuestions,
        ...(turnstileToken ? { turnstileToken } : {})
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Lỗi xuất bản lên Cloudflare KV.');
    }

    const record = {
      signature,
      id: data.id,
      url: data.url,
      deleteToken: data.deleteToken || ''
    };
    saveCachedPublish(record);
    closeStatusAlert();
    openPublishModal(record);
    setStatus('Đã xuất bản link chia sẻ thành công!', 'success');
  } catch (err) {
    const msg = err.message || 'Lỗi xuất bản.';
    setStatus(msg, 'error');
    finishProgressAlert({
      title: 'Không thể xuất bản link',
      message: msg,
      type: 'error'
    });
  } finally {
    setBusyState(false);
  }
}

function shuffleItems(items) {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

function sampleRandomQuestions(bank, count) {
  const validPool = shuffleItems(bank.filter(isQuestionAnswered));
  if (validPool.length >= count) {
    return validPool.slice(0, count);
  }
  const missingPool = shuffleItems(bank.filter((q) => !isQuestionAnswered(q)));
  return [...validPool, ...missingPool].slice(0, count);
}

function beginAbortableTask() {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  const controller = new AbortController();
  activeAbortController = controller;
  setBusyState(true, true);
  return controller;
}

function endAbortableTask(controller) {
  if (activeAbortController === controller) {
    activeAbortController = null;
    setBusyState(false, false);
  }
}

function setBusyState(isBusy, canAbort = false) {
  [btnScan, btnAiNormalize, btnAiTopUp, importBankBtn, btnPublish, btnPlayNow, btnDownloadHtml].forEach((el) => {
    if (el) el.disabled = isBusy;
  });
  if (btnCancelAi) {
    btnCancelAi.hidden = !(isBusy && canAbort);
  }
}

function setStatus(message, type = 'info') {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
}

function clearStatusAutoCloseTimer() {
  if (statusAutoCloseTimer) {
    clearTimeout(statusAutoCloseTimer);
    statusAutoCloseTimer = null;
  }
}

function setStatusAlertVisual(type = 'info') {
  if (!statusAlertIcon) return;
  const map = {
    loading: { cls: 'qq-alert-icon-info', icon: 'fa-solid fa-spinner fa-spin' },
    info: { cls: 'qq-alert-icon-info', icon: 'fa-solid fa-circle-info' },
    success: { cls: 'qq-alert-icon-success', icon: 'fa-solid fa-circle-check' },
    warning: { cls: 'qq-alert-icon-warning', icon: 'fa-solid fa-triangle-exclamation' },
    error: { cls: 'qq-alert-icon-danger', icon: 'fa-solid fa-circle-xmark' }
  };
  const cfg = map[type] || map.info;
  statusAlertIcon.className = `dmu-alert-icon ${cfg.cls}`;
  statusAlertIcon.innerHTML = `<i class="${cfg.icon}"></i>`;
}

function showProgressAlert({
  title = 'Đang xử lý...',
  message = 'Vui lòng đợi trong giây lát.',
  percent = 0,
  label = 'Tiến độ thực hiện',
  indeterminate = false,
  canAbort = true
} = {}) {
  if (!statusAlertModal) return;
  clearStatusAutoCloseTimer();
  isStatusTaskRunning = true;
  setStatusAlertVisual('loading');
  if (statusAlertTitle) statusAlertTitle.textContent = title;
  if (statusAlertMessage) statusAlertMessage.textContent = message;
  if (statusProgressBox) statusProgressBox.hidden = false;
  if (btnStatusAbort) {
    btnStatusAbort.hidden = !canAbort;
    btnStatusAbort.disabled = false;
  }
  if (btnStatusClose) btnStatusClose.hidden = true;

  if (statusProgressFill) {
    statusProgressFill.classList.remove('is-success', 'is-error');
  }
  updateProgressAlert({ message, percent, label, indeterminate });
  statusAlertModal.hidden = false;
}

function updateProgressAlert({ message, percent, label, indeterminate } = {}) {
  if (message !== undefined && statusAlertMessage) {
    statusAlertMessage.textContent = message;
  }
  if (label !== undefined && statusProgressLabel) {
    statusProgressLabel.textContent = label;
  }
  if (typeof indeterminate === 'boolean' && statusProgressFill) {
    statusProgressFill.classList.toggle('is-indeterminate', indeterminate);
    if (indeterminate) {
      statusProgressFill.style.width = '';
      if (statusProgressPercent) statusProgressPercent.textContent = 'Đang xử lý';
      statusProgressTrack?.removeAttribute('aria-valuenow');
    }
  }
  if (typeof percent === 'number' && !Number.isNaN(percent)) {
    const safePct = Math.max(0, Math.min(100, Math.round(percent)));
    if (statusProgressFill) {
      statusProgressFill.classList.remove('is-indeterminate');
      statusProgressFill.style.width = `${safePct}%`;
    }
    if (statusProgressPercent) {
      statusProgressPercent.textContent = `${safePct}%`;
    }
    statusProgressTrack?.setAttribute('aria-valuenow', String(safePct));
  }
}

function finishProgressAlert({ title, message, type = 'success', autoCloseMs = 0 } = {}) {
  if (!statusAlertModal) return;
  clearStatusAutoCloseTimer();
  isStatusTaskRunning = false;
  setStatusAlertVisual(type);
  if (title && statusAlertTitle) statusAlertTitle.textContent = title;
  if (message && statusAlertMessage) statusAlertMessage.textContent = message;
  if (btnStatusAbort) {
    btnStatusAbort.hidden = true;
    btnStatusAbort.disabled = false;
  }
  if (btnStatusClose) btnStatusClose.hidden = false;

  if (statusProgressBox && !statusProgressBox.hidden && statusProgressFill) {
    statusProgressFill.classList.remove('is-indeterminate', 'is-success', 'is-error');
    if (type === 'success') {
      statusProgressFill.style.width = '100%';
      statusProgressFill.classList.add('is-success');
      if (statusProgressPercent) statusProgressPercent.textContent = '100%';
      statusProgressTrack?.setAttribute('aria-valuenow', '100');
    } else if (type === 'error') {
      statusProgressFill.classList.add('is-error');
      if (statusProgressPercent && statusProgressPercent.textContent === 'Đang xử lý') {
        statusProgressPercent.textContent = 'Lỗi';
      }
    } else if (statusProgressPercent && statusProgressPercent.textContent === 'Đang xử lý') {
      statusProgressPercent.textContent = 'Đã dừng';
    }
  }

  statusAlertModal.hidden = false;
  if (autoCloseMs > 0) {
    statusAutoCloseTimer = setTimeout(() => {
      closeStatusAlert();
    }, autoCloseMs);
  }
}

function showBlockingAlert({ title = 'Thông báo', message = '', type = 'error' } = {}) {
  if (!statusAlertModal) return;
  clearStatusAutoCloseTimer();
  isStatusTaskRunning = false;
  setStatusAlertVisual(type);
  if (statusAlertTitle) statusAlertTitle.textContent = title;
  if (statusAlertMessage) statusAlertMessage.textContent = message;
  if (statusProgressBox) statusProgressBox.hidden = true;
  if (btnStatusAbort) btnStatusAbort.hidden = true;
  if (btnStatusClose) btnStatusClose.hidden = false;
  statusAlertModal.hidden = false;
}

function closeStatusAlert() {
  clearStatusAutoCloseTimer();
  isStatusTaskRunning = false;
  if (statusAlertModal) {
    statusAlertModal.hidden = true;
  }
}

function showToast(message, type = 'info', duration = 3200) {
  if (!toastContainer || !message) return;
  const iconMap = {
    success: 'fa-solid fa-circle-check',
    warning: 'fa-solid fa-triangle-exclamation',
    error: 'fa-solid fa-circle-xmark',
    info: 'fa-solid fa-circle-info'
  };
  const toast = document.createElement('div');
  toast.className = `qq-toast qq-toast-${type}`;
  toast.innerHTML = `<i class="${iconMap[type] || iconMap.info}" aria-hidden="true"></i><span>${escapeHtml(String(message))}</span>`;
  toastContainer.appendChild(toast);

  while (toastContainer.children.length > 3) {
    toastContainer.firstElementChild?.remove();
  }

  setTimeout(() => {
    toast.classList.add('is-leaving');
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

function safeFilename(name) {
  return name.replace(/[^a-zA-Z0-9_\-\u00C0-\u1EF9\s]/g, '').trim().replace(/\s+/g, '_') || 'DEC_Quiz';
}
