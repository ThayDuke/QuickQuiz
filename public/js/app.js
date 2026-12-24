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
  splitTextIntoAiChunks,
  buildRepresentativeAiExcerpt
} from './scanner/rule-scanner.js';
import { buildStandaloneQuizHtml, escapeHtml } from './generator/qtemp-builder.js';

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
const btnAiGenerate = document.getElementById('btnAiGenerate');
const btnCancelAi = document.getElementById('btnCancelAi');
const btnSaveDraft = document.getElementById('btnSaveDraft');
const btnRestoreDraft = document.getElementById('btnRestoreDraft');
const statusEl = document.getElementById('status');

const previewPanel = document.getElementById('previewPanel');
const questionCountBadge = document.getElementById('questionCountBadge');
const previewSubtitle = document.getElementById('previewSubtitle');
const questionsContainer = document.getElementById('questionsContainer');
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

const publishModal = document.getElementById('publishModal');
const publishedUrlInput = document.getElementById('publishedUrlInput');
const btnCopyUrl = document.getElementById('btnCopyUrl');
const btnOpenQuiz = document.getElementById('btnOpenQuiz');
const btnClosePublishModal = document.getElementById('btnClosePublishModal');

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
  if (!btnRestoreDraft) return;
  const draft = readManualDraft();
  btnRestoreDraft.hidden = !draft;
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

  // Settings modal
  btnSettings?.addEventListener('click', () => {
    customApiKeyInput.value = getCustomApiKey();
    settingsModal.hidden = false;
  });
  btnCloseSettings?.addEventListener('click', () => {
    settingsModal.hidden = true;
  });
  btnSaveSettings?.addEventListener('click', () => {
    saveCustomApiKey(customApiKeyInput.value);
    settingsModal.hidden = true;
    setStatus('Đã lưu Gemini API Key vào trình duyệt.', 'success');
  });

  // Quota Alert modal
  btnQuotaCancel?.addEventListener('click', () => {
    quotaAlertModal.hidden = true;
    pendingQuotaRetry = null;
  });
  btnQuotaSave?.addEventListener('click', async () => {
    const newKey = (quotaApiKeyInput.value || '').trim();
    if (!newKey) {
      setStatus('Vui lòng nhập Gemini API Key trước khi tiếp tục.', 'error');
      quotaApiKeyInput.focus();
      return;
    }
    saveCustomApiKey(newKey);
    quotaAlertModal.hidden = true;
    setStatus('Đã lưu API Key cá nhân. Đang tiếp tục tác vụ...', 'info');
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
    rawInput.value = '';
    scheduleDraftSave();
    setStatus('Đã xóa nội dung ô nhập.', 'info');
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
    clearDraftStorage();
    setStatus('Đã xóa toàn bộ dữ liệu và bản nháp.', 'info');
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
  btnAiGenerate?.addEventListener('click', () => generateQuestionsWithAi(getQuestionCount(), false));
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
    } catch {
      setStatus('Không thể tự động sao chép, hãy bấm Ctrl+C.', 'warning');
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
        setStatus(data.error || 'Không thể dùng AI nhận diện cột Excel. Chuyển sang quét văn bản.', 'warning');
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
            setStatus(`AI đã ánh xạ cột: ${mapped.questions.length} câu hợp lệ (bỏ qua ${mapped.skippedCount} dòng lỗi).`, 'warning');
          }
          return;
        }
      }

      handleScan();
    } catch (err) {
      if (err.name === 'AbortError') {
        setStatus('Đã hủy tác vụ nhận diện cột Excel.', 'warning');
        return;
      }
      setStatus(err.message || 'Lỗi khi nhận diện cấu trúc bảng Excel.', 'warning');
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
    try {
      while (imgIdx < files.length) {
        const file = files[imgIdx];
        setStatus(`Đang nén và bóc tách ảnh ${imgIdx + 1}/${files.length} (${file.name})...`, 'info');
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
      }

      if (collected.length === 0) {
        setStatus('Không tìm thấy câu hỏi trắc nghiệm trong ảnh đã chọn.', 'error');
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        const note = collected.length > 0 ? ` Đã giữ lại ${collected.length} câu đã bóc tách.` : '';
        setStatus(`Đã dừng xử lý OCR hình ảnh.${note}`, 'warning');
        return;
      }
      const savedNote = collected.length > 0 ? ` (đã giữ lại ${collected.length} câu từ các ảnh trước)` : '';
      setStatus(`${err.message || 'Lỗi OCR.'}${savedNote}`, 'error');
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
    setStatus('File PDF vượt quá giới hạn 10MB. Vui lòng tách bớt trang hoặc chụp ảnh đề.', 'error');
    return;
  }

  setStatus(`Đang đọc file PDF ${file.name}...`, 'info');
  const dataUrl = await readFileAsDataUrl(file);

  const runPdfOcr = async () => {
    const controller = beginAbortableTask();
    setStatus('Đang gửi PDF lên Gemini AI để bóc tách câu hỏi...', 'info');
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
      } else {
        setStatus('Không tìm thấy câu hỏi trắc nghiệm trong file PDF.', 'error');
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setStatus('Đã dừng xử lý file PDF.', 'warning');
        return;
      }
      setStatus(err.message || 'Lỗi bóc tách PDF.', 'error');
    } finally {
      endAbortableTask(controller);
    }
  };

  await runPdfOcr();
}

function handleScan(overrideSourceText = null) {
  const sourceText = typeof overrideSourceText === 'string' ? overrideSourceText : rawInput.value;
  const text = sourceText.trim();
  if (!text) {
    setStatus('Vui lòng nhập dữ liệu hoặc tải file trước khi tạo đề.', 'error');
    return;
  }

  const result = scanQuestionsFromText(text);
  if (result.hasStructure && result.questions.length > 0) {
    applyNormalizedBank(result.questions, 'Dữ liệu chuẩn hóa');
  } else {
    openAiConfirmModal();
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
  const validation = validateQuestionBank(currentQuestions);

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

  if (fullBankQuestions.length > currentQuestions.length) {
    previewSubtitle.textContent = `${sourceLabel}: Lấy ngẫu nhiên ${currentQuestions.length}/${fullBankQuestions.length} câu.${missingNote}${warnNote}`;
  } else {
    previewSubtitle.textContent = `${sourceLabel}: ${currentQuestions.length} câu hỏi.${missingNote}${warnNote}`;
  }

  if (missingCount > 0) {
    setStatus(
      `Đã nhận diện ${currentQuestions.length} câu, nhưng còn ${missingCount} câu thiếu đáp án đúng. Vui lòng bấm chọn đáp án đúng trên thẻ câu hỏi!`,
      'warning'
    );
  } else if (validation.affectedCount > 0) {
    setStatus(
      `Đã nhận diện ${currentQuestions.length} câu (có ${validation.affectedCount} câu cần lưu ý về logic/trùng lặp).`,
      'warning'
    );
  } else if (currentBranch === 'normalized' && currentQuestions.length < targetN) {
    setStatus(`Đã nhận diện ${currentQuestions.length} câu (ít hơn mục tiêu ${targetN} câu).`, 'warning');
  } else {
    setStatus(`Sẵn sàng ${currentQuestions.length} câu hỏi hợp lệ.`, 'success');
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

async function generateQuestionsWithAi(totalNeeded, isTopUp = false) {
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
    btnAiTopUp.hidden = collected.length >= getQuestionCount();
    previewSubtitle.textContent = subtitleText;
    renderQuestionsPreview({ scroll: batchIdx === 0 });
    saveDraftNow();
  };

  const runFromCurrentBatch = async () => {
    const controller = beginAbortableTask();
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

        setStatus(
          `Đang gọi AI sinh đợt ${batchIdx + 1}/${batches.length}${chunkNote} (${collected.length}/${totalGoal} câu)...`,
          'info'
        );

        const res = await fetch('/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text: batchText,
            questionCount: batchCount,
            customApiKey: getCustomApiKey(),
            topic: quizTitle.value.trim(),
            existingQuestions: collected.map((item) => item.q)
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
      setStatus(`Hoàn tất! Đã tạo ${collected.length} câu hỏi kèm giải thích.${longNote}`, 'success');
    } catch (err) {
      if (err.name === 'AbortError') {
        if (collected.length > 0) {
          setStatus(`Đã dừng theo yêu cầu. Giữ lại ${collected.length} câu hỏi đã tạo.`, 'warning');
        } else {
          setStatus('Đã dừng gọi AI.', 'warning');
        }
        return;
      }
      const savedNote = collected.length > 0 ? ` (đã giữ lại ${collected.length} câu ở các đợt trước)` : '';
      setStatus(`${err.message || 'Lỗi khi gọi AI.'}${savedNote}`, 'error');
    } finally {
      endAbortableTask(controller);
    }
  };

  await runFromCurrentBatch();
}

function handleQuotaErrorIfNeeded(status, data, retryFn) {
  if (status === 429 && data?.code === 'SERVER_QUOTA_EXCEEDED') {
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
    const html = await buildStandaloneQuizHtml(title, currentQuestions, { timeLimitMinutes });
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
  } catch (err) {
    setStatus(err.message || 'Lỗi khi đóng gói HTML.', 'error');
  }
}

async function handlePublish() {
  if (!validateQuestionsReadyForOutput()) return;

  setStatus('Đang xuất bản bài thi lên Cloudflare...', 'info');
  setBusyState(true);
  try {
    const title = quizTitle.value.trim() || 'DEC Quiz';
    const timeLimitMinutes = getTimeLimitMinutes();

    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        timeLimitMinutes,
        questions: currentQuestions
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Lỗi xuất bản lên Cloudflare KV.');
    }

    publishedUrlInput.value = data.url;
    btnOpenQuiz.href = data.url;
    publishModal.hidden = false;
    setStatus('Đã xuất bản link chia sẻ thành công!', 'success');
  } catch (err) {
    setStatus(err.message || 'Lỗi xuất bản.', 'error');
  } finally {
    setBusyState(false);
  }
}

function sampleRandomQuestions(bank, count) {
  const pool = [...bank];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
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
  [btnScan, btnAiGenerate, btnAiTopUp, importBankBtn, btnPublish, btnPlayNow, btnDownloadHtml].forEach((el) => {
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

function safeFilename(name) {
  return name.replace(/[^a-zA-Z0-9_\-\u00C0-\u1EF9\s]/g, '').trim().replace(/\s+/g, '_') || 'DEC_Quiz';
}
