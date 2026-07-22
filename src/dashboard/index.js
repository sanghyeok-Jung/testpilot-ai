import { translations } from './i18n.js';

let currentKB = [];
let currentTestCases = [];
let selectedTestCase = null;
let currentSpecForTC = null;

let currentLocale = localStorage.getItem('tp_locale') || 'en';
const API_BASE = '';
let jobToTestCaseMap = {};

let ws;
let activeJobId = null;

// Global 1-second timer: updates elapsed time for all active progress elements from server-persisted startedAt.
setInterval(() => {
  document.querySelectorAll('.spec-progress-info[data-started-at]').forEach(el => {
    const startedAt = el.getAttribute('data-started-at');
    if (!startedAt) return;
    const elapsedSec = Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000);
    const mins = Math.floor(elapsedSec / 60);
    const secs = elapsedSec % 60;
    const timeStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
    const span = el.querySelector('.elapsed-time');
    if (span) span.textContent = `(${timeStr})`;
  });
}, 1000);

// Apply translations helper
function applyTranslations() {
  const dict = translations[currentLocale] || translations['en'];
  
  document.querySelectorAll('[data-i18n]').forEach(element => {
    const key = element.getAttribute('data-i18n');
    if (dict[key]) {
      if (element.querySelector('.spinner') || element.querySelector('.badge')) {
        const textNode = Array.from(element.childNodes).find(n => n.nodeType === Node.TEXT_NODE);
        if (textNode) textNode.nodeValue = dict[key];
      } else {
        element.innerText = dict[key];
      }
    }
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
    const key = element.getAttribute('data-i18n-placeholder');
    if (dict[key]) {
      element.setAttribute('placeholder', dict[key]);
    }
  });
}

function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}`;
  console.log(`[WS] Connecting to ${wsUrl}...`);
  ws = new WebSocket(wsUrl);

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleWsMessage(msg);
    } catch (e) {
      console.error("[WS] Message parsing failed:", e);
    }
  };

  ws.onclose = () => {
    console.warn("[WS] Connection lost. Retrying in 3 seconds...");
    setTimeout(connectWebSocket, 3000);
  };
}

function handleWsMessage(msg) {
  const dict = translations[currentLocale] || translations['en'];
  
  if (msg.type === 'spec_updated') {
    console.log("[WS] Specification generation queue state changed. Reloading KB list...");
    fetchKB();
  } else if (msg.type === 'spec_generation_progress') {
    // Progress events from backend; elapsed time is handled by global timer, no action needed here.
  } else if (msg.type === 'queue_status') {
    msg.jobs.forEach(job => {
      jobToTestCaseMap[job.id] = job.testcaseId;
      // Sync states inside active inline node
      const tcId = job.testcaseId;
      const badge = document.querySelector(`#node-${tcId} .badge-tc-state`);
      if (badge) {
        badge.className = `badge-tc-state ${job.status}`;
        badge.innerText = job.status;
      }
      
      const runBtn = document.querySelector(`#node-${tcId} .btn-run-inline`);
      const cancelBtn = document.querySelector(`#node-${tcId} .btn-cancel-inline`);
      if (runBtn && cancelBtn) {
        if (job.status === 'running' || job.status === 'pending') {
          runBtn.disabled = true;
          runBtn.innerText = job.status === 'running' 
            ? (currentLocale === 'ko' ? '🤖 에이전트 주행 중...' : '🤖 Running Autopilot...') 
            : (currentLocale === 'ko' ? '🤖 주행 큐 대기 중...' : '🤖 Enqueued...');
          cancelBtn.classList.remove('hide');

          // Restore inline logs on page refresh
          const logsBox = document.getElementById(`logs-${tcId}`);
          if (logsBox) {
            logsBox.classList.remove('hide');
            if (job.logs && job.logs.length > 0) {
              logsBox.innerHTML = '';
              job.logs.forEach(log => appendInlineLog(tcId, log));
            }
          }
        } else {
          runBtn.disabled = false;
          runBtn.innerText = currentLocale === 'ko' ? '🤖 자율 주행 QA 시작' : 'Run Autopilot QA';
          cancelBtn.classList.add('hide');
        }
      }
    });
    renderQueue(msg.jobs);
  } else if (msg.type === 'job_start') {
    activeJobId = msg.jobId;
    jobToTestCaseMap[msg.jobId] = msg.testcaseId;
    
    const logsBox = document.getElementById(`logs-${msg.testcaseId}`);
    if (logsBox) {
      logsBox.classList.remove('hide');
      logsBox.innerHTML = `<div class="text-muted">${dict.runner_waiting_logs}</div>`;
    }
  } else if (msg.type === 'progress') {
    const tcId = msg.testcaseId || jobToTestCaseMap[msg.jobId];
    if (tcId) {
      appendInlineLog(tcId, msg.log);
    }
  } else if (msg.type === 'job_end') {
    const tcId = msg.testcaseId || jobToTestCaseMap[msg.jobId];
    if (tcId) {
      const logsBox = document.getElementById(`logs-${tcId}`);
      if (logsBox) {
        const logDiv = document.createElement('div');
        logDiv.style.marginTop = '8px';
        logDiv.style.fontWeight = 'bold';
        
        if (msg.status === 'completed') {
          logDiv.style.color = '#10b981';
          logDiv.innerHTML = dict.log_test_success;
        } else if (msg.status === 'cancelled') {
          logDiv.style.color = '#94a3b8';
          logDiv.innerHTML = dict.log_test_cancelled;
        } else {
          logDiv.style.color = '#ef4444';
          logDiv.innerHTML = `${dict.log_test_failed} <span style="color:var(--accent-red)">${msg.error || 'Unknown Error'}</span>`;
        }
        logsBox.appendChild(logDiv);
        logsBox.scrollTop = logsBox.scrollHeight;
      }
      
      const badge = document.querySelector(`#node-${tcId} .badge-tc-state`);
      if (badge) {
        badge.className = `badge-tc-state ${msg.status === 'completed' ? 'success' : 'failed'}`;
        badge.innerText = msg.status === 'completed' ? 'success' : 'failed';
      }
      
      const runBtn = document.querySelector(`#node-${tcId} .btn-run-inline`);
      const cancelBtn = document.querySelector(`#node-${tcId} .btn-cancel-inline`);
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerText = currentLocale === 'ko' ? '🤖 자율 주행 QA 시작' : 'Run Autopilot QA';
      }
      if (cancelBtn) cancelBtn.classList.add('hide');
    }
    
    if (activeJobId === msg.jobId) {
      activeJobId = null;
    }
    fetchKB(); // Refresh to finalize testcase metadata scripts & logs
  }
}

function appendInlineLog(tcId, log) {
  const logsBox = document.getElementById(`logs-${tcId}`);
  if (!logsBox) return;

  if (logsBox.querySelector('.text-muted')) {
    logsBox.innerHTML = '';
  }

  const logDiv = document.createElement('div');
  const actionType = (log.action || log.type || 'info').toLowerCase();
  logDiv.className = `log-line ${actionType}`;
  logDiv.style.padding = '4px 0';
  logDiv.style.borderBottom = '1px solid rgba(255,255,255,0.04)';
  logDiv.style.fontSize = '0.75rem';

  let badge = '';
  const actUpper = (log.action || log.type || '').toUpperCase();
  if (actUpper === 'CLICK' || actUpper === 'TYPE' || actUpper === 'ACTION') {
    badge = `<span class="log-badge badge-action">${actUpper}</span> `;
  } else if (actUpper === 'VERIFY' || actUpper === 'ASSERTION') {
    badge = `<span class="log-badge badge-assertion">VERIFY</span> `;
  } else if (actUpper === 'NAVIGATE' || actUpper === 'NAVIGATION') {
    badge = `<span class="log-badge badge-nav">NAV</span> `;
  } else if (actUpper === 'FAIL' || actUpper === 'ERROR') {
    badge = `<span class="log-badge badge-err">FAIL</span> `;
  } else if (actUpper) {
    badge = `<span class="log-badge badge-action">${actUpper}</span> `;
  }

  if (log.healed || log.selfHealed) {
    badge += '<span class="log-badge badge-heal">HEALED 🛠️</span> ';
  }

  let textContent = log.thought || log.message || log.explanation || '';
  if (log.value && actUpper !== 'VERIFY') {
    textContent += ` -> "${log.value}"`;
  } else if (log.value && actUpper === 'VERIFY') {
    textContent += ` [검증: ${log.value}]`;
  }

  if (log.selector) {
    textContent += ` [${log.selector}]`;
  }

  let screenshotBtn = '';
  const shotPath = log.screenshot || log.screenshotPath;
  if (shotPath) {
    const cleanPath = shotPath.replace(/\\/g, '/');
    screenshotBtn = ` <button class="btn-inline-screenshot" style="padding:1px 4px; font-size:0.65rem; background:rgba(59,130,246,0.15); border:1px solid var(--accent-blue); color:var(--accent-blue); border-radius:3px; cursor:pointer; margin-left:4px;" data-src="${cleanPath}">📸 스크린샷</button>`;
  }

  const stepLabel = log.step ? `<span style="color:var(--text-muted); margin-right:4px;">Step ${log.step}.</span>` : '';
  logDiv.innerHTML = `${badge}${stepLabel}<span>${escapeHtml(textContent)}</span>${screenshotBtn}`;
  logsBox.appendChild(logDiv);
  logsBox.scrollTop = logsBox.scrollHeight;

  // Bind screenshot button inside logs feed
  logDiv.querySelector('.btn-inline-screenshot')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openScreenshotModal(e);
  });
}

function renderQueue(jobs) {
  const dict = translations[currentLocale] || translations['en'];
  const pendingOrRunning = jobs.filter(j => j.status === 'pending' || j.status === 'running');
  if (el.queueCount) {
    el.queueCount.innerText = `${pendingOrRunning.length} Jobs`;
  }
  
  if (!el.queueList) return; // Prevent crashes in single column layout

  el.queueList.innerHTML = jobs.map(job => {
    let cancelBtn = '';
    if (job.status === 'pending' || job.status === 'running') {
      cancelBtn = `<button class="btn-cancel-job" data-id="${job.id}">${dict.btn_cancel}</button>`;
    }

    return `
      <div class="queue-item ${job.status}">
        <div class="queue-item-info">
          <div class="queue-item-title">${job.testcaseSummary}</div>
          <div class="queue-item-meta">
            <span>ID: ${job.testcaseId}</span> | 
            <span class="badge-status ${job.status}">${job.status}</span>
          </div>
        </div>
        <div class="queue-item-actions">
          ${cancelBtn}
        </div>
      </div>
    `;
  }).join('');

  document.querySelectorAll('.btn-cancel-job').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const id = e.target.getAttribute('data-id');
      await cancelJob(id);
    });
  });
}

async function cancelJob(jobId) {
  const dict = translations[currentLocale] || translations['en'];
  try {
    const res = await fetch(`${API_BASE}/api/queue/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId })
    });
    const result = await res.json();
    if (!result.success) {
      alert(dict.alert_cancel_failed);
    }
  } catch (err) {
    console.error("Failed to cancel job:", err);
  }
}

function appendRealtimeLog(log) {
  const dict = translations[currentLocale] || translations['en'];
  if (el.agentLogs.querySelector('.text-muted')) {
    el.agentLogs.innerHTML = '';
  }

  const existingLogCard = document.getElementById(`step-card-${log.step}`);
  const logHtml = `
    <div>
      <span class="log-step">Step ${log.step}:</span>
      <span class="log-action ${log.action}">${log.action}</span>
      ${log.healed ? `<span class="badge badge-purple" style="font-size:0.65rem; padding:2px 6px; margin-left:4px;">${dict.log_self_healed}</span>` : ''}
    </div>
    <div class="log-thought">" ${log.thought} "</div>
    ${log.action === 'CLICK' || log.action === 'TYPE' ? `<div style="font-size:0.75rem; color:var(--text-secondary); margin-top:2px;">${dict.log_selector_label} <code>${log.selector || 'Acquiring Element...'}</code></div>` : ''}
    ${log.screenshot ? `<span class="log-screenshot-link btn-view-shot" data-src="${log.screenshot}">${dict.log_screenshot_btn}</span>` : ''}
  `;

  if (existingLogCard) {
    existingLogCard.innerHTML = logHtml;
  } else {
    const card = document.createElement('div');
    card.id = `step-card-${log.step}`;
    card.className = 'log-entry';
    card.innerHTML = logHtml;
    el.agentLogs.appendChild(card);
  }

  document.querySelectorAll('.btn-view-shot').forEach(btn => {
    btn.removeEventListener('click', openScreenshotModal);
    btn.addEventListener('click', openScreenshotModal);
  });

  el.agentLogs.scrollTop = el.agentLogs.scrollHeight;
}

function openScreenshotModal(e) {
  const src = e.target.getAttribute('data-src');
  showImageModal(src);
}

document.addEventListener('DOMContentLoaded', () => {
  initElements();
  fetchKB();
  connectWebSocket();
  applyTranslations();
  initUploadTrigger();
});

// Cache elements
let el = {};
function initElements() {
  el.kbList = document.getElementById('kb-list');
  el.btnReviewSpec = document.getElementById('btn-review-spec');
  el.btnGenerateTc = document.getElementById('btn-generate-tc');
  el.reviewResultContainer = document.getElementById('review-result-container');
  el.reviewContent = document.getElementById('review-content');
  el.tcResultContainer = document.getElementById('tc-result-container');
  el.tcList = document.getElementById('tc-list');
  el.targetUrl = null;
  el.selectedTcName = null;
  el.btnRunAgent = null;
  el.runStatusContainer = null;
  el.runStatusText = null;
  el.progressSpinner = null;
  el.agentLogs = null;
  el.queueList = null;
  el.queueCount = null;
  el.detailModal = document.getElementById('detail-modal');
  el.modalTitle = document.getElementById('modal-title');
  el.modalBody = document.getElementById('modal-body');
  el.closeBtn = document.querySelector('.close-btn');

  // File Upload Elements
  el.uploadTrigger = document.getElementById('btn-upload-trigger');
  el.fileInput = document.getElementById('file-input');

  // Split-Screen Interactive Modal
  el.splitModal = document.getElementById('split-modal');
  el.pdfFrame = document.getElementById('pdf-viewer-frame');
  el.reviewViewer = document.getElementById('review-viewer-panel');
  el.chatTimeline = document.getElementById('chat-timeline');
  el.chatInput = document.getElementById('chat-input');
  el.btnSendChat = document.getElementById('btn-send-chat');
  el.closeSplitBtn = document.querySelector('.close-split-btn');
  el.btnFinalizeSpec = document.getElementById('btn-finalize-spec');

  // Viewer Tabs
  el.tabViewAi = document.getElementById('tab-view-ai');
  el.tabViewOrig = document.getElementById('tab-view-orig');
  el.tabViewReview = document.getElementById('tab-view-review');

  // i18n Lang Selector
  el.langSelector = document.getElementById('lang-selector');

  // Version History Modal
  el.historyModal = document.getElementById('history-modal');
  el.closeHistoryBtn = document.querySelector('.close-history-btn');
  el.historyBody = document.getElementById('history-modal-body');

  // Settings elements caching
  el.btnSettingsToggle = document.getElementById('btn-settings-toggle');
  el.settingsModal = document.getElementById('settings-modal');
  el.closeSettingsBtn = document.querySelector('.close-settings-btn');
  el.settingsProvider = document.getElementById('settings-provider');
  el.settingsApiKey = document.getElementById('settings-api-key');
  el.settingsBaseUrl = document.getElementById('settings-base-url');
  el.settingsModel = document.getElementById('settings-model');
  el.settingsNumCtx = document.getElementById('settings-num-ctx');
  el.settingsEnableCot = document.getElementById('settings-enable-cot');
  el.btnSaveSettings = document.getElementById('btn-save-settings');
  el.groupApiKey = document.getElementById('group-api-key');
  el.groupBaseUrl = document.getElementById('group-base-url');

  // Event Listeners
  el.btnReviewSpec?.addEventListener('click', runSpecReview);
  el.btnGenerateTc?.addEventListener('click', runTCGeneration);
  el.btnRunAgent?.addEventListener('click', runAutonomousQA);
  
  el.closeBtn.addEventListener('click', () => {
    el.detailModal.classList.add('hide');
  });

  el.closeSplitBtn.addEventListener('click', () => {
    el.splitModal.classList.add('hide');
    el.pdfFrame.src = 'about:blank';
  });

  el.closeHistoryBtn.addEventListener('click', () => {
    el.historyModal.classList.add('hide');
  });

  el.btnSettingsToggle.addEventListener('click', () => {
    loadLlmSettings();
    el.settingsModal.classList.remove('hide');
  });

  el.closeSettingsBtn.addEventListener('click', () => {
    el.settingsModal.classList.add('hide');
  });

  el.btnSaveSettings.addEventListener('click', saveLlmSettings);

  el.settingsProvider.addEventListener('change', (e) => {
    toggleLlmFieldVisibility(e.target.value);
  });

  // TC Edit Modal bindings
  document.getElementById('close-tc-edit-btn')?.addEventListener('click', closeTcEditModal);
  document.getElementById('btn-modal-tc-cancel')?.addEventListener('click', closeTcEditModal);

  const tcEditForm = document.getElementById('tc-edit-modal-form');
  if (tcEditForm) {
    tcEditForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const mode = document.getElementById('modal-tc-mode').value;
      const title = document.getElementById('modal-tc-spec-title').value;
      const tcId = document.getElementById('modal-tc-id').value;
      const summary = document.getElementById('modal-tc-summary').value.trim();
      const type = document.getElementById('modal-tc-type').value;
      const given = document.getElementById('modal-tc-given').value.trim();
      const when = document.getElementById('modal-tc-when').value.trim();
      const then = document.getElementById('modal-tc-then').value.trim();

      if (!summary) {
        alert(currentLocale === 'ko' ? '시나리오 요약을 입력해 주세요.' : 'Please enter a summary.');
        return;
      }

      const btnSave = document.getElementById('btn-modal-tc-save');
      btnSave.disabled = true;
      btnSave.innerText = currentLocale === 'ko' ? '저장 중...' : 'Saving...';

      try {
        const endpoint = mode === 'add' ? '/api/kb/testcase/add' : '/api/kb/testcase/update';
        const payload = {
          title,
          testcase: {
            id: tcId || undefined,
            summary,
            type,
            scenario: { given, when, then }
          }
        };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (!res.ok) throw new Error(await res.text());
        closeTcEditModal();
        const successMsg = mode === 'add'
          ? (translations[currentLocale].alert_tc_added || 'New test case added successfully!')
          : (translations[currentLocale].alert_tc_saved || 'Test case updated successfully!');
        alert(successMsg);
        fetchKB();
      } catch (err) {
        alert((currentLocale === 'ko' ? '저장 실패: ' : 'Save failed: ') + err.message);
      } finally {
        btnSave.disabled = false;
        btnSave.innerText = translations[currentLocale].btn_save_tc || 'Save TC';
      }
    });
  }

  // Lang selector change listener
  el.langSelector.value = currentLocale;
  el.langSelector.addEventListener('change', (e) => {
    currentLocale = e.target.value;
    localStorage.setItem('tp_locale', currentLocale);
    applyTranslations();
    fetchKB();
  });

  window.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) {
      el.settingsModal.classList.add('hide');
    }
    if (e.target === el.splitModal) {
      el.splitModal.classList.add('hide');
      el.pdfFrame.src = 'about:blank';
    }
    if (e.target === el.detailModal) {
      el.detailModal.classList.add('hide');
    }
    if (e.target === el.historyModal) {
      el.historyModal.classList.add('hide');
    }
    if (e.target === document.getElementById('tc-edit-modal')) {
      closeTcEditModal();
    }
  });

  initModalObserver();
}

// ==========================================
// Global Modal Scroll Lock & ESC Key Manager
// ==========================================
function updateBodyScrollLock() {
  const openModals = document.querySelectorAll('.modal:not(.hide)');
  if (openModals.length > 0) {
    document.body.classList.add('modal-open');
  } else {
    document.body.classList.remove('modal-open');
  }
}

function initModalObserver() {
  const modals = document.querySelectorAll('.modal');
  const observer = new MutationObserver(() => {
    updateBodyScrollLock();
  });

  modals.forEach(modal => {
    observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
  });

  // Global ESC key listener to close any active modal
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Esc') {
      const openModals = document.querySelectorAll('.modal:not(.hide)');
      if (openModals.length > 0) {
        openModals.forEach(modal => {
          modal.classList.add('hide');
          if (modal.id === 'split-modal') {
            const pdfFrame = document.getElementById('pdf-viewer-frame');
            if (pdfFrame) pdfFrame.src = 'about:blank';
          }
        });
        updateBodyScrollLock();
      }
    }
  });

  updateBodyScrollLock();
}

// ==========================================
// File Drag and Drop logic (Strict PDF upload)
// ==========================================
let isUploading = false;

function initUploadTrigger() {
  if (!el.uploadTrigger || !el.fileInput) return;

  el.uploadTrigger.addEventListener('click', () => {
    if (isUploading) return;
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', (e) => {
    if (isUploading) return;
    if (e.target.files.length > 0) {
      handleUploadedFile(e.target.files[0]);
    }
  });
}

async function handleUploadedFile(file) {
  if (isUploading) return;
  
  const dict = translations[currentLocale] || translations['en'];
  const ext = file.name.split('.').pop().toLowerCase();
  
  if (ext !== 'pdf') {
    alert(dict.alert_pdf_only);
    return;
  }

  isUploading = true;
  el.uploadTrigger.disabled = true;
  const originalText = el.uploadTrigger.innerHTML;
  el.uploadTrigger.innerHTML = `<span>⏳</span> <span>${currentLocale === 'ko' ? '업로드 중...' : 'Uploading...'}</span>`;
  
  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await fetch('/api/kb/upload', {
      method: 'POST',
      headers: getLlmHeaders(),
      body: formData
    });
    
    if (!res.ok) throw new Error(await res.text());
    
    const result = await res.json();
    fetchKB();
  } catch (err) {
    alert(dict.alert_save_failed + err.message);
  } finally {
    isUploading = false;
    el.uploadTrigger.disabled = false;
    el.fileInput.value = '';
    el.uploadTrigger.innerHTML = originalText;
  }
}

let activeFetchPromise = null;

// ==========================================
// 지식베이스 조회 및 관리 (아코디언 트리 포함)
// ==========================================
async function fetchKB() {
  if (activeFetchPromise) {
    return activeFetchPromise;
  }

  activeFetchPromise = (async () => {
    const dict = translations[currentLocale] || translations['en'];
    try {
      const res = await fetch(`${API_BASE}/api/kb`);
      if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
      const data = await res.json();
      currentKB = data;

    
    if (data.length === 0) {
      el.kbList.innerHTML = `<div class="kb-list-placeholder">${dict.kb_empty}</div>`;
      return;
    }
    
    el.kbList.innerHTML = data.map((item, index) => {
      const isReviewing = item.status === 'reviewing';
      const isReviewError = item.status === 'review_error';
      const isFinalizing = item.status === 'generating_testcases';
      const isFinalizeError = item.status === 'finalize_error';
      
      let badgeClass = 'draft';
      let statusText = currentLocale === 'ko' ? '초안' : 'Draft';
      if (item.status === 'completed') {
        badgeClass = 'completed';
        statusText = currentLocale === 'ko' ? '완료' : 'Completed';
      } else if (isReviewing || isFinalizing) {
        badgeClass = 'reviewing';
        statusText = isFinalizing 
          ? (currentLocale === 'ko' ? '테스트 생성중' : 'TC Generating')
          : (currentLocale === 'ko' ? '리뷰 진행중' : 'AI Reviewing');
      } else if (isReviewError || isFinalizeError) {
        badgeClass = 'review_error';
        statusText = isFinalizeError
          ? (currentLocale === 'ko' ? '설계 오류' : 'TC Error')
          : (currentLocale === 'ko' ? '리뷰 오류' : 'Review Error');
      }
      
      // Control action buttons based on status
      let actionButtons = '';
      if (isReviewError || isFinalizeError) {
        actionButtons = `
          <button class="btn btn-secondary btn-kb-retry" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; background: #f59e0b; border: 1px solid #f59e0b; color: #000; box-shadow: 0 1px 3px rgba(245, 158, 11, 0.4); align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2;" data-index="${index}">🔄 ${currentLocale === 'ko' ? '재시도' : 'Retry'}</button>
        `;
      } else if (item.status === 'draft') {
        // Cancel Edit (Rollback) option if version is > 1
        const enableRollback = item.version > 1 
          ? `<button class="btn btn-secondary btn-kb-rollback" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2;" data-index="${index}">${dict.btn_cancel_edit}</button>` 
          : '';
        actionButtons = `
          ${enableRollback}
          <button class="btn btn-secondary btn-kb-rename" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: var(--text-primary);" data-index="${index}">${dict.btn_rename}</button>
          <button class="btn btn-secondary btn-kb-finalize" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2; background: #10b981; border: 1px solid #10b981; color: #fff;" data-index="${index}">✔️ ${currentLocale === 'ko' ? '완료 처리' : 'Finalize'}</button>
        `;
      } else if (item.status === 'completed') {
        // Completed: history travel button
        actionButtons = `
          <button class="btn btn-secondary btn-kb-history" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2; background:rgba(59,130,246,0.15); border:1px solid var(--accent-blue); color:var(--accent-blue);" data-index="${index}">🕰️ ${dict.btn_history}</button>
          <button class="btn btn-secondary btn-kb-rename" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: var(--text-primary);" data-index="${index}">${dict.btn_rename}</button>
        `;
      }

      // Independent Delete Button aligned to the right-most corner with solid red background
      const deleteButtonHtml = `
        <button class="btn btn-danger btn-kb-delete" style="padding: 2px 6px; font-size: 0.6rem; font-weight: 700; text-transform: uppercase; border-radius: 4px; background: var(--accent-red); border: 1px solid var(--accent-red); color: #fff; box-shadow: 0 1px 3px rgba(239, 68, 68, 0.4); align-self: center; height: fit-content; white-space: nowrap; line-height: 1.2;" data-index="${index}">${dict.btn_delete}</button>
      `;

      // Render sub-testcases tree structure if finalized
      let testcasesHtml = "";
      if (item.status === 'completed' && item.testcases && item.testcases.length > 0) {
        testcasesHtml = `
          <div class="kb-item-children" style="margin-top: 10px;">
            ${item.testcases.map(tc => {
              const tcStateClass = tc.status || "idle";
              const isRunning = tc.status === 'running';
              const isPending = tc.status === 'pending';
              const isBusy = isRunning || isPending;

              const runBtnText = isRunning
                ? (currentLocale === 'ko' ? '🤖 에이전트 주행 중...' : '🤖 Running Autopilot...')
                : (isPending
                    ? (currentLocale === 'ko' ? '🤖 주행 큐 대기 중...' : '🤖 Enqueued...')
                    : (currentLocale === 'ko' ? '🤖 자율 QA 시작' : 'Run Autopilot QA'));
              
              const runDisabledAttr = isBusy ? 'disabled' : '';
              const cancelHideClass = isBusy ? '' : 'hide';

              const showScriptBtn = tc.scriptPath ? `<button class="btn btn-secondary btn-inline-script" style="font-size:0.75rem; padding:4px 8px;" data-file="${tc.scriptPath}">${currentLocale === 'ko' ? '📄 스크립트' : '📄 Script'}</button>` : '';
              const showRcaBtn = tc.rcaPath ? `<button class="btn btn-danger btn-inline-rca" style="font-size:0.75rem; padding:4px 8px; background:rgba(239,68,68,0.2); border:1px solid var(--accent-red); color:var(--accent-red);" data-file="${tc.rcaPath}">${currentLocale === 'ko' ? '🚨 원인분석' : '🚨 RCA'}</button>` : '';

              const tcTypeClass = tc.type === 'edge_case' ? 'edge_case' : 'happy_path';
              const tcTypeLabel = tc.type === 'edge_case' ? 'Edge Case' : 'Happy Path';

              return `
                <div class="tc-tree-node" id="node-${tc.id}">
                  <div class="tc-tree-header" style="display:flex; justify-content:space-between; align-items:center;">
                    <div style="display:flex; align-items:center; gap:8px; flex:1; overflow:hidden;">
                      <span class="badge-tc-type ${tcTypeClass}">${tcTypeLabel}</span>
                      <span class="tc-tree-title" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                        <strong>${tc.id}</strong>: ${escapeHtml(tc.summary || '')}
                      </span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                      <span class="badge-tc-state ${tcStateClass}">${tc.status}</span>
                      <button class="btn-action-sm btn-edit-tc-trigger" title="${translations[currentLocale].btn_edit_tc || 'Edit TC'}" data-title="${item.name}" data-tc-id="${tc.id}">✏️</button>
                      <button class="btn-action-sm btn-danger btn-delete-tc-trigger" title="${translations[currentLocale].btn_delete_tc || 'Delete TC'}" data-title="${item.name}" data-tc-id="${tc.id}">🗑️</button>
                    </div>
                  </div>
                  
                  <div class="tc-run-panel hide" id="panel-${tc.id}">
                    <!-- Detailed Scenario Inspector -->
                    <div class="tc-scenario-box">
                      <div class="tc-scenario-item">
                        <span class="tc-scenario-label">Given:</span>
                        <span class="tc-scenario-value">${escapeHtml(tc.scenario?.given || '-')}</span>
                      </div>
                      <div class="tc-scenario-item">
                        <span class="tc-scenario-label">When:</span>
                        <span class="tc-scenario-value">${escapeHtml(tc.scenario?.when || '-')}</span>
                      </div>
                      <div class="tc-scenario-item">
                        <span class="tc-scenario-label">Then:</span>
                        <span class="tc-scenario-value">${escapeHtml(tc.scenario?.then || '-')}</span>
                      </div>
                    </div>

                    <!-- Platform Select Dropdown -->
                    <div class="inline-input-group" style="margin-top: 8px; margin-bottom: 8px;">
                      <label style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:4px; display:block;">${currentLocale === 'ko' ? '실행 플랫폼 선택' : 'Target Platform'}</label>
                      <select class="inline-platform-select" id="platform-${tc.id}" style="width:100%; padding:6px 8px; border-radius:6px; background:rgba(255,255,255,0.03); border:1px solid var(--card-border); color:#fff; font-size:0.8rem; outline:none; font-family:inherit;">
                        <option value="web_browser">🌐 Web Browser (Playwright)</option>
                        <option value="android_app" disabled>🤖 Android App (Appium) - Coming Soon</option>
                        <option value="ios_app" disabled>🍎 iOS App (Appium) - Coming Soon</option>
                      </select>
                    </div>

                    <!-- Target Entrypoint Input -->
                    <div class="inline-input-group" id="container-url-${tc.id}">
                      <label style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:4px; display:block;">${currentLocale === 'ko' ? '테스트 타깃 진입점 URL' : 'Test Entrypoint URL'}</label>
                      <input type="url" class="inline-target-url" id="url-${tc.id}" placeholder="https://example.com" value="https://google.com" style="width:100%; padding:6px 8px; border-radius:6px; background:rgba(255,255,255,0.03); border:1px solid var(--card-border); color:#fff; font-size:0.8rem; outline:none; font-family:inherit;">
                    </div>
                    
                    <!-- Run Autopilot trigger -->
                    <div style="display:flex; gap:8px; margin-top:8px; align-items:center;">
                      <button class="btn btn-blue btn-run-inline" ${runDisabledAttr} data-title="${item.name}" data-tc-id="${tc.id}">${runBtnText}</button>
                      <button class="btn btn-secondary btn-cancel-inline ${cancelHideClass}" data-tc-id="${tc.id}" id="cancel-${tc.id}">❌ ${currentLocale === 'ko' ? '취소' : 'Cancel'}</button>
                    </div>

                    <!-- Inline logs feed -->
                    <div class="inline-logs-container hide" id="logs-${tc.id}"></div>

                    <!-- Code Snippet Area -->
                    <div style="display:flex; gap:8px; margin-top:12px;">
                      ${showScriptBtn}
                      ${showRcaBtn}
                    </div>

                    <div class="inline-script-viewer hide" id="script-view-${tc.id}" style="margin-top:8px;"></div>
                    <div class="inline-rca-viewer hide" id="rca-view-${tc.id}" style="margin-top:8px;"></div>
                  </div>
                </div>
              `;
            }).join('')}

            <div style="margin-top: 10px; text-align: right;">
              <button class="btn btn-secondary btn-add-tc-trigger" data-title="${item.name}" style="font-size:0.75rem; padding:6px 12px; background:rgba(139,92,246,0.1); border:1px solid rgba(139,92,246,0.3); color:#c084fc;">
                ${translations[currentLocale].btn_add_tc || '➕ Add Test Case'}
              </button>
            </div>
          </div>
        `;
      } else if (item.status === 'completed') {
        testcasesHtml = `
          <div class="kb-item-children" style="color:var(--text-secondary); font-size:0.75rem; text-align:center; padding:10px;">
            ${currentLocale === 'ko' ? '테스트케이스 도출 대기 중...' : 'Waiting for testcases scenario...'}
          </div>
        `;
      }

      let mainActionButton = '';
      if (isReviewing || isFinalizing) {
        mainActionButton = ''; // Handled dynamically by spec-progress-info label
      } else if (isReviewError || isFinalizeError) {
        const errTypeText = isFinalizeError
          ? (currentLocale === 'ko' ? '설계 중 오류가 발생했습니다.' : 'Error occurred during TC Design.')
          : (currentLocale === 'ko' ? '리뷰 중 오류가 발생했습니다.' : 'Error occurred during AI Review.');
        mainActionButton = `
          <button class="btn btn-blue btn-view-split" disabled style="width:100%; padding:8px; font-size:0.8rem; opacity:0.6; cursor:not-allowed; background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.3); color:var(--accent-red);">
            ❌ ${errTypeText}
          </button>
          <div style="font-size:0.75rem; color:var(--accent-red); padding:8px; background:rgba(239,68,68,0.05); border-radius:4px; border:1px solid rgba(239,68,68,0.2); margin-top:4px; word-break:break-all;">
            🚨 <strong>Error Message:</strong> ${item.errorMsg || 'Unknown compilation error'}
          </div>
        `;
      } else {
        mainActionButton = `
          <button class="btn btn-blue btn-view-split" style="width:100%; padding:8px; font-size:0.8rem;" data-index="${index}">
            🔍 ${currentLocale === 'ko' ? '기획서 상세 미리보기 & 챗봇 검토' : 'Detail Preview & Chatbot Review'}
          </button>
        `;
      }

      // Progress text with elapsed time from server-persisted startedAt
      let progressHtml = "";
      if (isReviewing || isFinalizing) {
        const isCurrentlyActive = !!item.isActive;
        let label = "";
        if (isCurrentlyActive) {
          label = isFinalizing
            ? (currentLocale === 'ko' ? '테스트케이스 및 테스트 스크립트 생성 중...' : 'Designing testcases & scripts...')
            : (currentLocale === 'ko' ? 'AI 기획 분석 및 리뷰 생성 중...' : 'Analyzing specification and reviews...');
        } else {
          label = isFinalizing
            ? (currentLocale === 'ko' ? '대기열 진입 및 테스트케이스 생성 대기 중...' : 'Enqueued & awaiting testcase generation...')
            : (currentLocale === 'ko' ? '대기열 진입 및 AI 기획 분석 대기 중...' : 'Enqueued & awaiting AI analysis...');
        }

        const startedAt = (isCurrentlyActive && item.startedAt) ? item.startedAt : '';
        let elapsedStr = '';
        if (startedAt) {
          const elapsedSec = Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000);
          const mins = Math.floor(elapsedSec / 60);
          const secs = elapsedSec % 60;
          elapsedStr = mins > 0 ? `(${mins}m ${secs}s)` : `(${secs}s)`;
        }
        progressHtml = `<div class="spec-progress-info" id="progress-info-${item.name}" data-started-at="${startedAt}" style="font-size:0.75rem; color:#60a5fa; margin-top:2px; font-family:monospace; padding-left:24px;">⏳ ${label} <span class="elapsed-time">${elapsedStr}</span></div>`;
      }

      return `
        <div class="kb-item" style="display:flex; flex-direction:column; gap:8px; border-bottom:1px solid rgba(255,255,255,0.05); padding-bottom:12px; margin-bottom:12px; width:100%;">
          <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
            <span class="kb-item-title" style="font-weight:600; font-size:0.9rem; display:flex; align-items:center; gap:6px; word-break:break-all;">
              📄 ${item.name}
              <span class="badge-version" style="margin-left:6px; margin-right:0;">V${item.version}</span>
              <span class="badge-kb-status ${badgeClass}" style="margin-left:6px; margin-right:0;">${statusText}</span>
            </span>
            <div style="display:flex; align-items:center; gap:12px; margin-left:auto;">
              <div style="display:flex; gap:6px;">
                ${actionButtons}
              </div>
              ${deleteButtonHtml}
            </div>
          </div>
          ${progressHtml}
          ${mainActionButton}
          ${testcasesHtml}
        </div>
      `;
    }).join('');
    
    // Bind Unified Preview Action
    document.querySelectorAll('.btn-view-split:not([disabled])').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        showSplitModal(spec);
      });
    });

    // Bind Rename Action
    document.querySelectorAll('.btn-kb-rename').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        const newTitle = prompt(currentLocale === 'ko' ? "변경할 제목을 입력하세요 (영문/숫자/언더바):" : "Enter new title (alphanumeric/underscore):", spec.name);
        if (newTitle && newTitle.trim() !== "" && newTitle.trim() !== spec.name) {
          await renameKB(spec.name, newTitle.trim());
        }
      });
    });

    // Bind Delete Action
    document.querySelectorAll('.btn-kb-delete').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        if (confirm(dict.alert_delete_confirm)) {
          await deleteKB(spec.name);
        }
      });
    });

    // Bind Rollback Cancel Action
    document.querySelectorAll('.btn-kb-rollback').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        if (confirm(currentLocale === 'ko' 
            ? `수정 중인 ${spec.name} (V${spec.version}) 내용을 파기하고 직전 완료본인 V${spec.version - 1} 상태로 복원하시겠습니까?`
            : `Discard current draft of ${spec.name} (V${spec.version}) and restore to completed V${spec.version - 1}?`)) {
          await rollbackKB(spec.name);
        }
      });
    });

    // Bind Spec Build Retry Action
    document.querySelectorAll('.btn-kb-retry').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        e.target.disabled = true;
        e.target.innerText = currentLocale === 'ko' ? '재시도 중...' : 'Retrying...';
        try {
          const res = await fetch('/api/kb/retry', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getLlmHeaders()
            },
            body: JSON.stringify({ title: spec.name })
          });
          if (!res.ok) throw new Error(await res.text());
          fetchKB();
        } catch (err) {
          alert(dict.alert_save_failed + err.message);
          fetchKB();
        }
      });
    });

    // Bind Spec Build Finalize Action
    document.querySelectorAll('.btn-kb-finalize').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        
        e.target.disabled = true;
        e.target.innerHTML = currentLocale === 'ko' ? '⏳ 완료 처리 중...' : '⏳ Finalizing...';
        
        try {
          const res = await fetch('/api/kb/finalize', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getLlmHeaders()
            },
            body: JSON.stringify({ title: spec.name })
          });
          if (!res.ok) throw new Error(await res.text());
          
          alert(
            currentLocale === 'ko'
              ? '기획 요건 확정 및 테스트케이스/시나리오 빌드가 완료되었습니다!'
              : 'Specification finalized, testcase scenario and script design completed!'
          );
          fetchKB();
        } catch (err) {
          alert((currentLocale === 'ko' ? '완료 처리 실패: ' : 'Finalization failed: ') + err.message);
          fetchKB();
        }
      });
    });

    // Bind Version History Modal trigger
    document.querySelectorAll('.btn-kb-history').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = e.target.getAttribute('data-index');
        const spec = currentKB[idx];
        await openVersionHistoryModal(spec.name);
      });
    });

    // Bind Tree Node Accordion Toggle
    document.querySelectorAll('.tc-tree-header').forEach(header => {
      header.addEventListener('click', (e) => {
        if (e.target.closest('.btn-edit-tc-trigger') || e.target.closest('.btn-delete-tc-trigger')) {
          return;
        }
        const node = header.closest('.tc-tree-node');
        const panel = node.querySelector('.tc-run-panel');
        node.classList.toggle('active');
        panel.classList.toggle('hide');
      });
    });

    // Bind Testcase Edit Trigger (Opens Modal Dialog)
    document.querySelectorAll('.btn-edit-tc-trigger').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const title = btn.getAttribute('data-title');
        const tcId = btn.getAttribute('data-tc-id');
        openTcEditModal(title, tcId);
      });
    });



    // Bind Testcase Delete Trigger
    document.querySelectorAll('.btn-delete-tc-trigger').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const title = btn.getAttribute('data-title');
        const tcId = btn.getAttribute('data-tc-id');

        const msg = currentLocale === 'ko'
          ? `테스트케이스 [${tcId}] 를 정말 삭제하시겠습니까?`
          : `Are you sure you want to delete test case [${tcId}]?`;

        if (!confirm(msg)) return;

        try {
          const res = await fetch('/api/kb/testcase/delete', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, testcaseId: tcId })
          });

          if (!res.ok) throw new Error(await res.text());
          alert(translations[currentLocale].alert_tc_deleted || 'Test case deleted!');
          fetchKB();
        } catch (err) {
          alert((currentLocale === 'ko' ? '삭제 실패: ' : 'Delete failed: ') + err.message);
        }
      });
    });

    // Bind Testcase Add Trigger (Opens Modal Dialog in Add Mode)
    document.querySelectorAll('.btn-add-tc-trigger').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const title = btn.getAttribute('data-title');
        openTcAddModal(title);
      });
    });

    // Bind Inline Script Viewer & Editor Action
    document.querySelectorAll('.btn-inline-script').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const fileName = btn.getAttribute('data-file');
        const tcNode = btn.closest('.tc-tree-node');
        const viewer = tcNode.querySelector('.inline-script-viewer');
        
        if (!viewer.classList.contains('hide')) {
          viewer.classList.add('hide');
          return;
        }

        viewer.innerHTML = `<p class="text-muted" style="font-size:0.75rem; padding: 4px;">Loading script...</p>`;
        viewer.classList.remove('hide');

        try {
          const res = await fetch(`/api/reports/script/${fileName}`);
          if (!res.ok) throw new Error("Script not found");
          const text = await res.text();

          viewer.innerHTML = `
            <div class="inline-code-box">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:6px; font-family: sans-serif;">
                <span style="color:var(--text-secondary); font-size:0.75rem; font-weight:600;">📄 Playwright Script: ${fileName}</span>
                <div style="display:flex; gap:6px;">
                  <button class="btn-action-sm btn-edit-script-trigger" style="font-size:0.7rem;">${translations[currentLocale].btn_edit_script || '✏️ Edit Code'}</button>
                  <button class="btn-action-sm" style="font-size:0.7rem;" onclick="const container = this.closest('.inline-code-box'); const txt = container.querySelector('textarea')?.value || container.querySelector('code')?.innerText; navigator.clipboard.writeText(txt); alert('Copied!');">📋 Copy</button>
                </div>
              </div>

              <!-- Code Display Mode -->
              <div class="script-display-view">
                <code style="display:block; max-height: 250px; overflow-y: auto; font-family: monospace; font-size: 0.75rem; color: #93c5fd; white-space: pre-wrap; word-break: break-all;">${escapeHtml(text)}</code>
              </div>

              <!-- Code Edit Mode (Hidden initially) -->
              <div class="script-edit-view hide" style="margin-top:6px;">
                <textarea class="script-editor-textarea">${escapeHtml(text)}</textarea>
                <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:8px;">
                  <button class="btn btn-secondary btn-cancel-script-edit" style="font-size:0.72rem; padding:4px 10px;">${translations[currentLocale].btn_cancel_tc || 'Cancel'}</button>
                  <button class="btn btn-blue btn-save-script-inline" data-file="${fileName}" style="font-size:0.72rem; padding:4px 10px;">${translations[currentLocale].btn_save_script || '💾 Save Script'}</button>
                </div>
              </div>
            </div>
          `;

          // Bind Edit/Cancel/Save events for script box
          const box = viewer.querySelector('.inline-code-box');
          const btnEditScript = box.querySelector('.btn-edit-script-trigger');
          const displayView = box.querySelector('.script-display-view');
          const editView = box.querySelector('.script-edit-view');
          const btnCancelScript = box.querySelector('.btn-cancel-script-edit');
          const btnSaveScript = box.querySelector('.btn-save-script-inline');
          const textarea = box.querySelector('.script-editor-textarea');

          btnEditScript.addEventListener('click', (ev) => {
            ev.stopPropagation();
            displayView.classList.toggle('hide');
            editView.classList.toggle('hide');
          });

          btnCancelScript.addEventListener('click', (ev) => {
            ev.stopPropagation();
            displayView.classList.remove('hide');
            editView.classList.add('hide');
          });

          btnSaveScript.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const newContent = textarea.value;
            btnSaveScript.disabled = true;
            btnSaveScript.innerText = currentLocale === 'ko' ? '저장 중...' : 'Saving...';

            try {
              const saveRes = await fetch('/api/reports/script/update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fileName, scriptContent: newContent })
              });

              if (!saveRes.ok) throw new Error(await saveRes.text());
              
              box.querySelector('code').innerText = newContent;
              displayView.classList.remove('hide');
              editView.classList.add('hide');
              alert(translations[currentLocale].alert_script_saved || 'Playwright script saved successfully!');
            } catch (saveErr) {
              alert((currentLocale === 'ko' ? '스크립트 저장 실패: ' : 'Failed to save script: ') + saveErr.message);
            } finally {
              btnSaveScript.disabled = false;
              btnSaveScript.innerText = translations[currentLocale].btn_save_script || '💾 Save Script';
            }
          });
        } catch (err) {
          viewer.innerHTML = `<p style="color:var(--accent-red); font-size:0.75rem;">Failed: ${err.message}</p>`;
        }
      });
    });

    // Bind Inline RCA Viewer Action
    document.querySelectorAll('.btn-inline-rca').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const fileName = btn.getAttribute('data-file');
        const tcNode = btn.closest('.tc-tree-node');
        const viewer = tcNode.querySelector('.inline-rca-viewer');
        
        if (!viewer.classList.contains('hide')) {
          viewer.classList.add('hide');
          return;
        }

        viewer.innerHTML = `<p class="text-muted" style="font-size:0.75rem; padding: 4px;">Loading RCA Report...</p>`;
        viewer.classList.remove('hide');

        try {
          const res = await fetch(`/api/reports/rca/${fileName}`);
          if (!res.ok) throw new Error("RCA Report not found");
          const text = await res.text();
          viewer.innerHTML = `
            <div style="background:rgba(239,68,68,0.05); border:1px solid rgba(239,68,68,0.2); border-radius:6px; padding:12px; font-size:0.75rem; text-align:left; color:#fda4af; max-height:250px; overflow-y:auto; font-family: sans-serif; white-space: pre-wrap;">
              ${formatMarkdown(text)}
            </div>
          `;
        } catch (err) {
          viewer.innerHTML = `<p style="color:var(--accent-red); font-size:0.75rem;">Failed: ${err.message}</p>`;
        }
      });
    });

    // Bind Inline Autopilot Run Action
    document.querySelectorAll('.btn-run-inline').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const title = btn.getAttribute('data-title');
        const tcId = btn.getAttribute('data-tc-id');
        const tcNode = btn.closest('.tc-tree-node');
        const inputUrl = tcNode.querySelector('.inline-target-url').value;

        if (!inputUrl || inputUrl.trim() === "") {
          alert(translations[currentLocale]?.alert_enter_url || "Please enter URL");
          return;
        }

        btn.disabled = true;
        btn.innerText = currentLocale === 'ko' ? '🤖 주행 큐 등록 중...' : '🤖 Enqueueing...';
        
        const logsBox = tcNode.querySelector('.inline-logs-container');
        logsBox.innerHTML = `<div class="text-muted">${currentLocale === 'ko' ? '주행 시작 대기 중...' : 'Waiting to start...'}</div>`;
        logsBox.classList.remove('hide');

        const cancelBtn = tcNode.querySelector('.btn-cancel-inline');
        cancelBtn.classList.remove('hide');

        try {
          const res = await fetch(`${API_BASE}/api/runner/run`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getLlmHeaders()
            },
            body: JSON.stringify({
              url: inputUrl.trim(),
              testcaseId: tcId,
              title: title
            })
          });

          if (!res.ok) throw new Error(await res.text());
          const data = await res.json();
          activeJobId = data.jobId;
          console.log(`[RUNNER-INLINE] Enqueued active job: ${activeJobId} for TC: ${tcId}`);
          
          btn.innerText = currentLocale === 'ko' ? '🤖 에이전트 주행 중...' : '🤖 Running Autopilot...';
        } catch (err) {
          alert(translations[currentLocale]?.alert_enqueue_failed + err.message);
          btn.disabled = false;
          btn.innerText = currentLocale === 'ko' ? '🤖 자율 QA 시작' : 'Run Autopilot QA';
          cancelBtn.classList.add('hide');
          logsBox.classList.add('hide');
        }
      });
    });

    // Bind Inline Cancel Action
    document.querySelectorAll('.btn-cancel-inline').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const tcId = btn.getAttribute('data-tc-id');
        const tcNode = btn.closest('.tc-tree-node');
        const runBtn = tcNode.querySelector('.btn-run-inline');

        btn.disabled = true;
        btn.innerText = currentLocale === 'ko' ? '취소 중...' : 'Cancelling...';

        try {
          const res = await fetch(`${API_BASE}/api/runner/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jobId: activeJobId, tcId })
          });
          
          if (!res.ok) throw new Error(await res.text());
        } catch (err) {
          alert(translations[currentLocale]?.alert_cancel_failed || "Cancel failed");
        } finally {
          btn.disabled = false;
          btn.classList.add('hide');
          btn.innerText = currentLocale === 'ko' ? '취소' : 'Cancel';
          
          if (runBtn) {
            runBtn.disabled = false;
            runBtn.innerText = currentLocale === 'ko' ? '🤖 자율 QA 시작' : 'Run Autopilot QA';
          }
          activeJobId = null;
          fetchKB();
        }
      });
    });

  } catch (err) {
    console.error("Failed to load KB:", err);
    el.kbList.innerHTML = `<div class="kb-list-placeholder" style="color:var(--accent-red)">${dict.kb_load_failed}</div>`;
  } finally {
    activeFetchPromise = null;
  }
  })();
  
  return activeFetchPromise;
}

async function rollbackKB(title) {
  const dict = translations[currentLocale] || translations['en'];
  try {
    const res = await fetch(`${API_BASE}/api/kb/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title })
    });
    
    if (!res.ok) throw new Error(await res.text());
    
    alert(dict.alert_rollback_success);
    fetchKB();
  } catch (err) {
    alert("Rollback failed: " + err.message);
  }
}

function openTcAddModal(title) {
  document.getElementById('modal-tc-mode').value = 'add';
  document.getElementById('modal-tc-spec-title').value = title;
  document.getElementById('modal-tc-id').value = '';
  document.getElementById('modal-tc-summary').value = '';
  document.getElementById('modal-tc-type').value = 'happy_path';
  document.getElementById('modal-tc-given').value = '';
  document.getElementById('modal-tc-when').value = '';
  document.getElementById('modal-tc-then').value = '';

  const modalTitle = document.getElementById('tc-edit-modal-title');
  if (modalTitle) {
    modalTitle.innerText = `${currentLocale === 'ko' ? '➕ 새 테스트케이스 추가' : '➕ Add New Test Case'} (${title})`;
  }

  const modal = document.getElementById('tc-edit-modal');
  if (modal) modal.classList.remove('hide');
}

function openTcEditModal(title, tcId) {
  const spec = currentKB.find(s => s.name === title);
  if (!spec || !spec.testcases) return;
  const tc = spec.testcases.find(t => t.id === tcId);
  if (!tc) return;

  document.getElementById('modal-tc-mode').value = 'edit';
  document.getElementById('modal-tc-spec-title').value = title;
  document.getElementById('modal-tc-id').value = tc.id;
  document.getElementById('modal-tc-summary').value = tc.summary || '';
  document.getElementById('modal-tc-type').value = tc.type || 'happy_path';
  document.getElementById('modal-tc-given').value = tc.scenario?.given || '';
  document.getElementById('modal-tc-when').value = tc.scenario?.when || '';
  document.getElementById('modal-tc-then').value = tc.scenario?.then || '';

  const modalTitle = document.getElementById('tc-edit-modal-title');
  if (modalTitle) {
    modalTitle.innerText = `${currentLocale === 'ko' ? '✏️ 테스트케이스 수정' : '✏️ Edit Test Case'} (${tc.id})`;
  }

  const modal = document.getElementById('tc-edit-modal');
  if (modal) modal.classList.remove('hide');
}

function closeTcEditModal() {
  const modal = document.getElementById('tc-edit-modal');
  if (modal) modal.classList.add('hide');
}

async function openVersionHistoryModal(title) {
  const dict = translations[currentLocale] || translations['en'];
  el.historyModal.classList.remove('hide');
  el.historyBody.innerHTML = `<p class="text-muted" style="padding:20px; text-align:center;">Loading history...</p>`;

  try {
    const res = await fetch(`${API_BASE}/api/kb/history?title=${title}`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    // Map history rows
    const historyRows = [];
    
    // Add current version row
    const isCurrentActive = data.status === 'completed';
    historyRows.push(`
      <tr>
        <td><strong>V${data.currentVersion}</strong></td>
        <td><span class="badge-tc-state success">${data.status}</span></td>
        <td>${isCurrentActive ? `<span class="badge" style="background:rgba(59,130,246,0.2); color:var(--accent-blue); font-size:0.7rem;">Active</span>` : `<span class="badge-tc-state pending">Draft</span>`}</td>
        <td>-</td>
      </tr>
    `);

    // Add previous history items
    if (data.history && data.history.length > 0) {
      data.history.forEach(h => {
        const dateStr = new Date(h.timestamp).toLocaleString();
        historyRows.push(`
          <tr>
            <td>V${h.version}</td>
            <td>Completed</td>
            <td>${dateStr}</td>
            <td>
              <button class="tc-tree-btn btn-re-run btn-switch-ver" data-title="${title}" data-ver="${h.version}">
                ${dict.btn_activate}
              </button>
            </td>
          </tr>
        `);
      });
    }

    el.historyBody.innerHTML = `
      <table class="history-table">
        <thead>
          <tr>
            <th>Version</th>
            <th>Status</th>
            <th>Time / Action</th>
            <th>Switch</th>
          </tr>
        </thead>
        <tbody>
          ${historyRows.join('')}
        </tbody>
      </table>
    `;

    // Bind switch click action
    document.querySelectorAll('.btn-switch-ver').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const specTitle = e.target.getAttribute('data-title');
        const targetVer = e.target.getAttribute('data-ver');
        if (confirm(currentLocale === 'ko'
            ? `기획서 버전을 V${targetVer} 상태로 완전히 스위칭하시겠습니까? 현재 완성본은 아카이브에 백업됩니다.`
            : `Are you sure you want to switch to version V${targetVer}? Current active version will be archived.`)) {
          await switchSpecificationVersion(specTitle, targetVer);
        }
      });
    });

  } catch (err) {
    el.historyBody.innerHTML = `<p style="color:var(--accent-red); padding:20px; text-align:center;">Failed to load history: ${err.message}</p>`;
  }
}

async function switchSpecificationVersion(title, targetVersion) {
  const dict = translations[currentLocale] || translations['en'];
  try {
    const res = await fetch(`${API_BASE}/api/kb/switch-version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, targetVersion })
    });

    if (!res.ok) throw new Error(await res.text());
    
    alert(dict.alert_switch_success + targetVersion);
    el.historyModal.classList.add('hide');
    fetchKB();
  } catch (err) {
    alert("Switch version failed: " + err.message);
  }
}

async function triggerSingleTestCaseRun(title, testcaseId) {
  const dict = translations[currentLocale] || translations['en'];
  const targetUrl = el.targetUrl.value.trim();
  if (!targetUrl) {
    alert(dict.alert_enter_url);
    return;
  }

  try {
    const res = await fetch('/api/kb/run-tc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({ title, testcaseId, targetUrl })
    });

    if (!res.ok) throw new Error(await res.text());
    
    alert(currentLocale === 'ko'
      ? `시나리오 [${testcaseId}] 의 단독 재주행 명령이 접수되어 대기열에 추가되었습니다!`
      : `Testcase [${testcaseId}] single re-run enqueued successfully!`);
    
    fetchKB();
  } catch (err) {
    alert("Re-run failed: " + err.message);
  }
}

async function renameKB(oldTitle, newTitle) {
  const dict = translations[currentLocale] || translations['en'];
  try {
    const res = await fetch(`${API_BASE}/api/kb/rename`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({ oldTitle, newTitle })
    });
    
    if (res.status === 409) {
      alert(dict.alert_duplicate_title);
      return;
    }
    if (!res.ok) throw new Error(await res.text());
    
    alert(dict.alert_rename_success);
    fetchKB();
  } catch (err) {
    alert("Rename failed: " + err.message);
  }
}

async function deleteKB(title) {
  try {
    const res = await fetch(`${API_BASE}/api/kb/delete`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title })
    });
    if (!res.ok) throw new Error(await res.text());
    fetchKB();
  } catch (err) {
    alert("Delete failed: " + err.message);
  }
}

// ==========================================
// 4. Split-Screen Tabbed Viewer & Chatbot Feedback
// ==========================================
let activeSpec = null;

function showSplitModal(spec) {
  const dict = translations[currentLocale] || translations['en'];
  activeSpec = spec;
  
  el.splitModal.classList.remove('hide');

  // Tab navigation setup
  const tabs = [el.tabViewAi, el.tabViewOrig, el.tabViewReview];
  tabs.forEach(t => t.classList.remove('active'));
  el.tabViewAi.classList.add('active');

  // Display default AI Spec PDF
  el.pdfFrame.src = spec.aiPdfUrl;
  el.pdfFrame.classList.remove('hide');
  el.reviewViewer.classList.add('hide');

  // Tab switching triggers
  el.tabViewAi.onclick = () => {
    tabs.forEach(t => t.classList.remove('active'));
    el.tabViewAi.classList.add('active');
    el.pdfFrame.src = spec.aiPdfUrl;
    el.pdfFrame.classList.remove('hide');
    el.reviewViewer.classList.add('hide');
  };

  el.tabViewOrig.onclick = () => {
    tabs.forEach(t => t.classList.remove('active'));
    el.tabViewOrig.classList.add('active');
    el.pdfFrame.src = spec.originalPdfUrl;
    el.pdfFrame.classList.remove('hide');
    el.reviewViewer.classList.add('hide');
  };

  el.tabViewReview.onclick = () => {
    tabs.forEach(t => t.classList.remove('active'));
    el.tabViewReview.classList.add('active');
    el.pdfFrame.classList.add('hide');
    el.reviewViewer.classList.remove('hide');
    
    // Render Review markdown report content
    if (spec.reviewContent && spec.reviewContent.trim() !== "") {
      el.reviewViewer.innerHTML = formatMarkdown(spec.reviewContent);
    } else {
      el.reviewViewer.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px;">${currentLocale === 'ko' ? '정책 크로스 리뷰 보고서 작성 대기 중...' : 'Waiting for Policy Cross Review report compile...'}</p>`;
    }
  };

  // Adjust Right Panel UI states according to status (draft vs completed)
  const chatbotPane = el.splitModal.querySelector('.chatbot-pane');
  const finalizeArea = el.splitModal.querySelector('.finalize-area');
  
  if (spec.status === 'completed') {
    // Keep chat input active for new feedback/revisions (Auto-versioning to v+1)
    el.chatInput.disabled = false;
    el.btnSendChat.disabled = false;
    el.btnFinalizeSpec.disabled = true;
    finalizeArea.style.opacity = 0.6;
    
    const verNum = spec.version || 1;
    el.chatTimeline.innerHTML = `
      <div class="chat-bubble ai">
        <div>${currentLocale === 'ko' 
          ? `기획서 <strong>V${verNum}</strong>이 완료 승인되었습니다.<br>추가 요구사항이나 변경 피드백을 전송하시면 현재 V${verNum}가 아카이브 보존되며, <strong>V${verNum + 1} 개정판 기획서</strong> 작성 및 새 테스트케이스 도출이 진행됩니다.` 
          : `Specification <strong>V${verNum}</strong> is finalized.<br>Send new feedback to archive V${verNum} and rebuild <strong>V${verNum + 1} specification</strong> with new testcases.`}</div>
        <span class="timestamp">${formatTime(new Date())}</span>
      </div>
    `;
  } else {
    // Enable inputs and start button
    el.chatInput.disabled = false;
    el.btnSendChat.disabled = false;
    el.btnFinalizeSpec.disabled = false;
    finalizeArea.style.opacity = 1;
    
    el.chatTimeline.innerHTML = `
      <div class="chat-bubble ai">
        <div>${dict.chat_initial_msg}</div>
        <span class="timestamp">${formatTime(new Date())}</span>
      </div>
    `;
  }

  // Clone to clear listeners
  const newBtnSend = el.btnSendChat.cloneNode(true);
  el.btnSendChat.parentNode.replaceChild(newBtnSend, el.btnSendChat);
  el.btnSendChat = newBtnSend;

  el.btnSendChat.addEventListener('click', () => {
    sendFeedbackMessage();
  });

  el.chatInput.value = '';
  el.chatInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      sendFeedbackMessage();
    }
  };

  // Clone Finalize trigger
  const newBtnFinalize = el.btnFinalizeSpec.cloneNode(true);
  el.btnFinalizeSpec.parentNode.replaceChild(newBtnFinalize, el.btnFinalizeSpec);
  el.btnFinalizeSpec = newBtnFinalize;

  el.btnFinalizeSpec.addEventListener('click', () => {
    finalizeSpecification();
  });
}

async function sendFeedbackMessage() {
  const feedback = el.chatInput.value.trim();
  if (!feedback || !activeSpec) return;

  const dict = translations[currentLocale] || translations['en'];
  
  // 1. Append User bubble
  appendChatBubble('user', feedback);
  el.chatInput.value = '';

  // 2. Append Loading status bubble
  const loadingBubble = appendChatBubble('ai', currentLocale === 'ko' ? "피드백을 반영하여 기획 및 리뷰 리포트를 리빌딩하는 중입니다..." : "Applying feedback and rebuilding review report...");

  try {
    const res = await fetch('/api/kb/feedback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({
        title: activeSpec.name,
        feedback: feedback
      })
    });

    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();

    loadingBubble.remove();
    appendChatBubble('ai', currentLocale === 'ko'
      ? "✔️ 피드백 반영 작업이 단일 글로벌 대기열에 순차적으로 등록되었습니다. 2초 후 기획서 상세 창을 닫고 메인 화면으로 돌아갑니다."
      : "✔️ Rebuild task enqueued successfully. Closing preview modal in 2 seconds...");
    
    // Refresh KB list immediately so the user sees 'reviewing' state status
    await fetchKB();

    setTimeout(() => {
      el.splitModal.classList.add('hide');
    }, 2000);

  } catch (err) {
    loadingBubble.remove();
    appendChatBubble('ai', `❌ Error: ${err.message}`);
  }
}

async function finalizeSpecification() {
  if (!activeSpec) return;
  const dict = translations[currentLocale] || translations['en'];

  try {
    const res = await fetch('/api/kb/finalize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({
        title: activeSpec.name
      })
    });

    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();

    // Close preview modal smoothly
    el.splitModal.classList.add('hide');
    // Refresh KB list immediately to show the generating state with liveness details
    await fetchKB();

  } catch (err) {
    alert("Finalization failed: " + err.message);
  } finally {
    el.btnFinalizeSpec.disabled = false;
  }
}

function appendChatBubble(role, message) {
  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${role}`;
  bubble.innerHTML = `
    <div>${escapeHtml(message)}</div>
    <span class="timestamp">${formatTime(new Date())}</span>
  `;
  el.chatTimeline.appendChild(bubble);
  el.chatTimeline.scrollTop = el.chatTimeline.scrollHeight;
  return bubble;
}

function formatTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ==========================================
// Multi-LLM Settings Helper Functions
// ==========================================
function toggleLlmFieldVisibility(provider) {
  if (provider === 'ollama') {
    el.groupApiKey.classList.add('hide');
    el.groupBaseUrl.classList.remove('hide');
  } else {
    el.groupApiKey.classList.remove('hide');
    el.groupBaseUrl.classList.add('hide');
  }
}

function loadLlmSettings() {
  const configStr = localStorage.getItem('tp_llm_config');
  let config = { provider: 'gemini', apiKey: '', baseUrl: '', model: '', numCtx: '16384', enableCot: false };
  
  if (configStr) {
    try {
      config = JSON.parse(configStr);
    } catch (e) {}
  }
  
  el.settingsProvider.value = config.provider || 'gemini';
  el.settingsApiKey.value = config.apiKey || '';
  el.settingsBaseUrl.value = config.baseUrl || 'http://localhost:11434';
  el.settingsModel.value = config.model || '';
  el.settingsNumCtx.value = config.numCtx || '16384';
  el.settingsEnableCot.checked = config.enableCot || false;
  
  toggleLlmFieldVisibility(el.settingsProvider.value);
}

function saveLlmSettings() {
  const dict = translations[currentLocale] || translations['en'];
  const config = {
    provider: el.settingsProvider.value,
    apiKey: el.settingsApiKey.value.trim(),
    baseUrl: el.settingsBaseUrl.value.trim(),
    model: el.settingsModel.value.trim(),
    numCtx: el.settingsNumCtx.value,
    enableCot: el.settingsEnableCot.checked
  };
  
  localStorage.setItem('tp_llm_config', JSON.stringify(config));
  alert(dict.alert_settings_saved);
  el.settingsModal.classList.add('hide');
}

function getLlmHeaders() {
  const configStr = localStorage.getItem('tp_llm_config');
  let config = {};
  if (configStr) {
    try {
      config = JSON.parse(configStr);
    } catch (e) {}
  }
  if (!config.provider || config.provider.trim() === '') {
    config.provider = config.apiKey ? 'gemini' : 'ollama';
  }
  config.locale = currentLocale;
  return { 'x-llm-config': JSON.stringify(config) };
}

// ==========================================
// Spec Cross Review & TC Trigger flow (Bypassed but bound for reference)
// ==========================================
async function runSpecReview() {
  if (currentKB.length === 0) return;
  const dict = translations[currentLocale] || translations['en'];
  
  if (el.btnReviewSpec) el.btnReviewSpec.disabled = true;
  if (el.btnReviewSpec) el.btnReviewSpec.innerText = dict.btn_reviewing;
  el.reviewResultContainer?.classList.remove('hide');
  if (el.reviewContent) el.reviewContent.innerHTML = `<p class="text-muted">${dict.review_loading}</p>`;
  
  try {
    const activeSpec = currentKB[0];
    const res = await fetch(`${API_BASE}/api/review`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({ title: activeSpec.name, content: activeSpec.content })
    });
    
    if (!res.ok) throw new Error(await res.text());
    
    const result = await res.json();
    el.reviewContent.innerHTML = formatMarkdown(result.reportContent);
    currentSpecForTC = activeSpec.content;
    if (el.btnGenerateTc) el.btnGenerateTc.disabled = false;
  } catch (err) {
    if (el.reviewContent) el.reviewContent.innerHTML = `<p style="color:var(--accent-red)">${dict.alert_review_failed}${err.message}</p>`;
  } finally {
    if (el.btnReviewSpec) {
      el.btnReviewSpec.disabled = false;
      el.btnReviewSpec.innerText = dict.btn_start_review;
    }
  }
}

async function runTCGeneration() {
  if (!currentSpecForTC) return;
  const dict = translations[currentLocale] || translations['en'];
  
  if (el.btnGenerateTc) {
    el.btnGenerateTc.disabled = true;
    el.btnGenerateTc.innerText = dict.btn_designing;
  }
  el.tcResultContainer?.classList.remove('hide');
  if (el.tcList) el.tcList.innerHTML = `<p class="text-muted">${dict.tc_loading}</p>`;
  
  try {
    const res = await fetch(`${API_BASE}/api/generate-tc`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({
        title: 'ManuallyTriggered',
        specContent: currentSpecForTC,
        featureId: 'FEAT-MANUAL'
      })
    });
    
    if (!res.ok) throw new Error(await res.text());
    
    const result = await res.json();
    currentTestCases = result.testcases;
    
    el.tcList.innerHTML = result.testcases.map((tc, idx) => `
      <div class="tc-card" data-idx="${idx}">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span class="tc-id">${tc.id}</span>
          <span class="tc-type ${tc.type}">${tc.type.replace('_', ' ')}</span>
        </div>
        <div class="tc-summary">${tc.summary}</div>
      </div>
    `).join('');
    
    document.querySelectorAll('.tc-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const clickedCard = e.currentTarget;
        document.querySelectorAll('.tc-card').forEach(c => c.classList.remove('selected'));
        clickedCard.classList.add('selected');
        
        const idx = clickedCard.getAttribute('data-idx');
        selectedTestCase = currentTestCases[idx];
        selectedTestCase.featureId = 'FEAT-MANUAL';
        
        el.selectedTcName.innerText = `[${selectedTestCase.id}] ${selectedTestCase.summary}`;
        el.selectedTcName.classList.remove('text-muted');
        el.btnRunAgent.disabled = false;
      });
    });
    
  } catch (err) {
    if (el.tcList) el.tcList.innerHTML = `<p style="color:var(--accent-red)">${dict.alert_tc_failed}${err.message}</p>`;
  } finally {
    if (el.btnGenerateTc) {
      el.btnGenerateTc.disabled = false;
      el.btnGenerateTc.innerText = dict.btn_generate_tc;
    }
  }
}

async function runAutonomousQA() {
  if (!selectedTestCase) return;
  const dict = translations[currentLocale] || translations['en'];
  
  const initialUrl = el.targetUrl.value.trim();
  if (!initialUrl) {
    alert(dict.alert_enter_url);
    return;
  }
  
  el.btnRunAgent.disabled = true;
  el.btnRunAgent.innerText = dict.btn_run_agent_requesting;
  
  try {
    const res = await fetch(`${API_BASE}/api/run-test`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        ...getLlmHeaders()
      },
      body: JSON.stringify({
        initialUrl,
        testcase: selectedTestCase,
        featureId: selectedTestCase.featureId
      })
    });
    
    if (!res.ok) throw new Error(await res.text());
    
    const result = await res.json();
    if (result.success) {
      el.runStatusContainer.classList.remove('hide');
      el.runStatusText.innerText = currentLocale === 'ko' 
        ? "테스트 실행이 대기열에 추가되었습니다. 순서대로 실행됩니다..."
        : "Test execution registered. Fulfilling queue sequence...";
    }
  } catch (err) {
    alert(dict.alert_enqueue_failed + err.message);
  } finally {
    el.btnRunAgent.disabled = false;
    el.btnRunAgent.innerText = dict.btn_run_agent;
  }
}

// Show Image Modal
function showImageModal(src) {
  const dict = translations[currentLocale] || translations['en'];
  el.modalTitle.innerText = dict.modal_screenshot_title;
  el.modalBody.innerHTML = `<img src="${src}" alt="Execution Screenshot" />`;
  el.detailModal.classList.remove('hide');
}

// Show exported script
async function showScriptModal(filename) {
  const dict = translations[currentLocale] || translations['en'];
  el.modalTitle.innerText = `${dict.modal_script_title} (${filename})`;
  el.modalBody.innerHTML = `<p class="text-muted">Loading script...</p>`;
  el.detailModal.classList.remove('hide');
  
  try {
    const res = await fetch(`/exported_scripts/${filename}`);
    if (!res.ok) throw new Error("Failed to read file.");
    const code = await res.text();
    el.modalBody.innerHTML = `<pre style="background:#090d16; padding:16px; border-radius:8px; overflow-x:auto; text-align:left; color:#3b82f6; font-family:monospace; font-size:0.9rem; line-height:1.5; max-height: 500px;">${escapeHtml(code)}</pre>`;
  } catch (err) {
    el.modalBody.innerHTML = `<p style="color:var(--accent-red)">Failed to load script: ${err.message}</p>`;
  }
}

function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatMarkdown(md) {
  let html = md;
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/^\s*-\s*(.*$)/gim, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>)/gs, '<ul>$1</ul>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\n\n/g, '<br>');
  return html;
}

async function showRcaModal(filename) {
  const dict = translations[currentLocale] || translations['en'];
  el.modalTitle.innerText = dict.modal_rca_title;
  el.modalBody.innerHTML = `<p class="text-muted">Loading report...</p>`;
  el.detailModal.classList.remove('hide');
  
  try {
    const res = await fetch(`/debug_reports/${filename}`);
    if (!res.ok) throw new Error("Failed to read report file.");
    const content = await res.text();
    el.modalBody.innerHTML = `<div class="markdown-body" style="max-height:600px; text-align:left;">${formatMarkdown(content)}</div>`;
  } catch (err) {
    el.modalBody.innerHTML = `<p style="color:var(--accent-red)">Failed to load report: ${err.message}</p>`;
  }
}
