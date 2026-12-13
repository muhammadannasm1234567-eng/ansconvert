const state = {
  mode: 'audio',
  audioFormat: 'mp3',
  videoFormat: 'mp4',
  transcriptFormat: 'txt',
  bitrate: '320',
  resolution: '1080',
  inspectedInfo: null,
  formatsMeta: {},
  jobs: new Map(),
  seenJobIds: new Set(),
};

const els = {
  modeBadge: document.getElementById('modeBadge'),
  serverSettingsBtn: document.getElementById('serverSettingsBtn'),
  installPwaBtn: document.getElementById('installPwaBtn'),
  mobileGuideBtn: document.getElementById('mobileGuideBtn'),
  openFolderBtn: document.getElementById('openFolderBtn'),
  mobileModal: document.getElementById('mobileModal'),
  closeMobileModalBtn: document.getElementById('closeMobileModalBtn'),
  mobileTabSwitch: document.getElementById('mobileTabSwitch'),
  androidTabPanel: document.getElementById('androidTabPanel'),
  iosTabPanel: document.getElementById('iosTabPanel'),
  mobileQrImg: document.getElementById('mobileQrImg'),
  mobileLanUrl: document.getElementById('mobileLanUrl'),
  copyMobileUrlBtn: document.getElementById('copyMobileUrlBtn'),
  convertForm: document.getElementById('convertForm'),
  urlBar: document.querySelector('.url-bar'),
  urlInput: document.getElementById('urlInput'),
  optionsGrid: document.querySelector('.options-grid'),
  pasteBtn: document.getElementById('pasteBtn'),
  inspectBtn: document.getElementById('inspectBtn'),
  previewCard: document.getElementById('previewCard'),
  previewThumb: document.getElementById('previewThumb'),
  previewDuration: document.getElementById('previewDuration'),
  previewPlatform: document.getElementById('previewPlatform'),
  previewUploader: document.getElementById('previewUploader'),
  previewTitle: document.getElementById('previewTitle'),
  modeSwitch: document.getElementById('modeSwitch'),
  audioFormatGroup: document.getElementById('audioFormatGroup'),
  videoFormatGroup: document.getElementById('videoFormatGroup'),
  transcriptFormatGroup: document.getElementById('transcriptFormatGroup'),
  bitrateBlock: document.getElementById('bitrateBlock'),
  bitrateGroup: document.getElementById('bitrateGroup'),
  resolutionBlock: document.getElementById('resolutionBlock'),
  resolutionGroup: document.getElementById('resolutionGroup'),
  transcriptOptionsBlock: document.getElementById('transcriptOptionsBlock'),
  transcriptLangSelect: document.getElementById('transcriptLangSelect'),
  transcriptMethodSelect: document.getElementById('transcriptMethodSelect'),
  whisperModelSelect: document.getElementById('whisperModelSelect'),
  embedThumbRow: document.getElementById('embedThumbRow'),
  embedThumbInput: document.getElementById('embedThumbInput'),
  startTimeInput: document.getElementById('startTimeInput'),
  endTimeInput: document.getElementById('endTimeInput'),
  platformStrip: document.getElementById('platformStrip'),
  cookiesBrowserSelect: document.getElementById('cookiesBrowserSelect'),
  cookiesStatusBadge: document.getElementById('cookiesStatusBadge'),
  toggleCookiesTxtBtn: document.getElementById('toggleCookiesTxtBtn'),
  cookiesTxtBox: document.getElementById('cookiesTxtBox'),
  cookiesTxtInput: document.getElementById('cookiesTxtInput'),
  saveCookiesTxtBtn: document.getElementById('saveCookiesTxtBtn'),
  clearCookiesTxtBtn: document.getElementById('clearCookiesTxtBtn'),
  formError: document.getElementById('formError'),
  convertBtn: document.getElementById('convertBtn'),
  convertBtnLabel: document.getElementById('convertBtnLabel'),
  activeJobsSection: document.getElementById('activeJobsSection'),
  jobsList: document.getElementById('jobsList'),
  refreshHistoryBtn: document.getElementById('refreshHistoryBtn'),
  historyList: document.getElementById('historyList'),
  scrollProgressBar: document.getElementById('scrollProgressBar'),
  scrollTopBtn: document.getElementById('scrollTopBtn'),
};

function showError(message) {
  if (!message) {
    els.formError.classList.add('hidden');
    els.formError.textContent = '';
    return;
  }
  els.formError.textContent = message;
  els.formError.classList.remove('hidden');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatTimeAgo(ms) {
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Baru saja';
  if (mins < 60) return `${mins} menit lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} jam lalu`;
  return new Date(ms).toLocaleDateString('id-ID');
}

function getActiveFormat() {
  if (state.mode === 'video') return state.videoFormat;
  if (state.mode === 'transcript') return state.transcriptFormat;
  return state.audioFormat;
}

async function init() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.ok) {
      els.modeBadge.textContent = data.isElectron ? 'Aplikasi Desktop' : 'Web App Lokal';
      els.cookiesStatusBadge.classList.toggle('hidden', !data.hasCookiesFile);
      for (const fmt of data.formats || []) {
        state.formatsMeta[fmt.id] = fmt;
      }
      updateOptionAvailability();
    }
  } catch {
    // Ignore health fetch failure on initial load
  }
  loadHistory();
}

function updateOptionAvailability() {
  const activeFmt = getActiveFormat();
  const meta = state.formatsMeta[activeFmt];
  const isAudio = state.mode === 'audio';
  const isVideo = state.mode === 'video';
  const isTranscript = state.mode === 'transcript';
  const isLossy = meta ? meta.lossy : ['mp3', 'm4a', 'opus'].includes(activeFmt);
  const supportsThumb = meta ? meta.embedThumb : ['mp3', 'm4a', 'flac', 'mp4', 'mkv'].includes(activeFmt);

  els.audioFormatGroup.classList.toggle('hidden', !isAudio);
  els.videoFormatGroup.classList.toggle('hidden', !isVideo);
  els.transcriptFormatGroup.classList.toggle('hidden', !isTranscript);

  els.bitrateBlock.classList.toggle('hidden', !isAudio);
  els.resolutionBlock.classList.toggle('hidden', !isVideo);
  els.transcriptOptionsBlock.classList.toggle('hidden', !isTranscript);

  els.bitrateBlock.classList.toggle('disabled', isAudio && !isLossy);
  els.embedThumbRow.classList.toggle('hidden', !supportsThumb);

  if (isTranscript) {
    els.convertBtnLabel.textContent = `Buat & Download Transkrip (${activeFmt.toUpperCase()})`;
  } else if (isVideo) {
    els.convertBtnLabel.textContent = `Convert & Download Video (${activeFmt.toUpperCase()})`;
  } else {
    els.convertBtnLabel.textContent = `Convert & Download Audio (${activeFmt.toUpperCase()})`;
  }
}

els.modeSwitch.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-mode]');
  if (!tab || state.mode === tab.dataset.mode) return;
  state.mode = tab.dataset.mode;
  els.modeSwitch.querySelectorAll('.mode-tab').forEach((t) => {
    const active = t === tab;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  updateOptionAvailability();
  if (els.optionsGrid) {
    els.optionsGrid.classList.remove('panel-animate');
    void els.optionsGrid.offsetWidth;
    els.optionsGrid.classList.add('panel-animate');
  }
});

els.audioFormatGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-format]');
  if (!btn) return;
  state.audioFormat = btn.dataset.format;
  els.audioFormatGroup.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
  updateOptionAvailability();
});

els.videoFormatGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-format]');
  if (!btn) return;
  state.videoFormat = btn.dataset.format;
  els.videoFormatGroup.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
  updateOptionAvailability();
});

els.transcriptFormatGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-format]');
  if (!btn) return;
  state.transcriptFormat = btn.dataset.format;
  els.transcriptFormatGroup.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
  updateOptionAvailability();
});

els.bitrateGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-bitrate]');
  if (!btn) return;
  state.bitrate = btn.dataset.bitrate;
  els.bitrateGroup.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
});

els.resolutionGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-resolution]');
  if (!btn) return;
  state.resolution = btn.dataset.resolution;
  els.resolutionGroup.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
});

els.pasteBtn.addEventListener('click', async () => {
  showError('');
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) {
      els.urlInput.value = text.trim();
      inspectLink();
    } else {
      showError('Clipboard kosong.');
    }
  } catch {
    els.urlInput.focus();
    showError('Izin clipboard ditolak browser. Silakan tempel manual (Ctrl+V).');
  }
});

els.urlInput.addEventListener('input', () => {
  showError('');
  const current = els.urlInput.value.trim();
  if (state.inspectedInfo && current !== state.inspectedInfo.sourceUrl && current !== state.inspectedInfo.webpageUrl) {
    state.inspectedInfo = null;
    els.previewCard.classList.add('hidden');
  }
});

els.platformStrip.addEventListener('click', (e) => {
  const chip = e.target.closest('.platform-chip');
  if (!chip) return;
  els.urlInput.placeholder = `Contoh: ${chip.dataset.example}`;
  els.urlInput.focus();
});

els.toggleCookiesTxtBtn.addEventListener('click', () => {
  els.cookiesTxtBox.classList.toggle('hidden');
});

els.saveCookiesTxtBtn.addEventListener('click', async () => {
  const content = els.cookiesTxtInput.value.trim();
  const res = await fetch('/api/cookies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  const data = await res.json();
  if (data.ok) {
    els.cookiesStatusBadge.classList.toggle('hidden', !data.hasCookiesFile);
    if (data.hasCookiesFile) {
      els.cookiesBrowserSelect.value = 'file';
      els.cookiesTxtBox.classList.add('hidden');
    }
  }
});

els.clearCookiesTxtBtn.addEventListener('click', async () => {
  els.cookiesTxtInput.value = '';
  const res = await fetch('/api/cookies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '' }),
  });
  const data = await res.json();
  if (data.ok) {
    els.cookiesStatusBadge.classList.add('hidden');
    if (els.cookiesBrowserSelect.value === 'file') {
      els.cookiesBrowserSelect.value = '';
    }
  }
});

els.inspectBtn.addEventListener('click', () => inspectLink());

async function inspectLink() {
  const url = els.urlInput.value.trim();
  showError('');
  if (!url) {
    showError('Masukkan link video atau audio terlebih dahulu.');
    return;
  }

  els.inspectBtn.disabled = true;
  els.inspectBtn.textContent = 'Mengecek...';
  els.urlBar?.classList.add('is-loading');

  try {
    const res = await fetch('/api/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        cookiesBrowser: els.cookiesBrowserSelect.value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Gagal memeriksa link.');
    }

    const info = data.info;
    state.inspectedInfo = { ...info, sourceUrl: url };

    els.previewTitle.textContent = info.title || 'Media';
    els.previewPlatform.textContent = info.platform || 'Web';
    els.previewUploader.textContent = info.uploader || '';
    els.previewDuration.textContent = info.durationString || '';
    els.previewDuration.classList.toggle('hidden', !info.durationString);

    if (info.thumbnail) {
      els.previewThumb.src = info.thumbnail;
      els.previewThumb.classList.remove('hidden');
    } else {
      els.previewThumb.removeAttribute('src');
      els.previewThumb.classList.add('hidden');
    }

    els.previewCard.classList.remove('hidden');
  } catch (err) {
    els.previewCard.classList.add('hidden');
    showError(err.message);
  } finally {
    els.inspectBtn.disabled = false;
    els.inspectBtn.textContent = 'Cek Link';
    els.urlBar?.classList.remove('is-loading');
  }
}

els.convertForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');

  const url = els.urlInput.value.trim();
  if (!url) {
    showError('Masukkan link YouTube, TikTok, Instagram, atau X terlebih dahulu.');
    els.urlInput.focus();
    return;
  }

  els.convertBtn.disabled = true;
  els.convertBtnLabel.textContent = 'Memulai proses...';

  try {
    const titleHint = state.inspectedInfo && state.inspectedInfo.sourceUrl === url
      ? state.inspectedInfo.title
      : '';

    const res = await fetch('/api/convert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        format: getActiveFormat(),
        bitrate: state.bitrate,
        resolution: state.resolution,
        embedThumbnail: els.embedThumbInput.checked,
        startTime: els.startTimeInput.value.trim(),
        endTime: els.endTimeInput.value.trim(),
        cookiesBrowser: els.cookiesBrowserSelect.value,
        transcriptMethod: els.transcriptMethodSelect.value,
        transcriptLang: els.transcriptLangSelect.value,
        whisperModel: els.whisperModelSelect.value,
        titleHint,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Gagal memulai proses.');
    }

    const job = data.job;
    state.jobs.set(job.id, job);
    renderJobs();
    subscribeJobEvents(job.id);
  } catch (err) {
    showError(err.message);
  } finally {
    els.convertBtn.disabled = false;
    updateOptionAvailability();
  }
});

function subscribeJobEvents(jobId) {
  const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  source.onmessage = (event) => {
    try {
      const updated = JSON.parse(event.data);
      state.jobs.set(updated.id, updated);
      renderJobs();

      if (updated.status === 'completed') {
        source.close();
        loadHistory();
        if (updated.filename && updated.kind !== 'transcript') {
          triggerDownload(updated.filename);
        }
      } else if (updated.status === 'error' || updated.status === 'cancelled') {
        source.close();
      }
    } catch {
      // Ignore malformed SSE frame
    }
  };

  source.onerror = () => {
    source.close();
  };
}

function triggerDownload(filename) {
  const a = document.createElement('a');
  a.href = `/api/download/${encodeURIComponent(filename)}`;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function buildTranscriptPreviewBox(transcript) {
  const box = document.createElement('div');
  box.className = 'transcript-preview-box';

  const toolbar = document.createElement('div');
  toolbar.className = 'transcript-toolbar';

  const left = document.createElement('div');
  left.className = 'transcript-toolbar-left';

  let showTimestamps = true;

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'btn-ghost btn-sm';
  toggleBtn.textContent = 'Teks Polos';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn-inline btn-inspect';
  copyBtn.textContent = 'Salin Teks';

  left.append(toggleBtn, copyBtn);

  const infoSpan = document.createElement('span');
  infoSpan.className = 'history-sub';
  infoSpan.textContent = `${transcript.source || ''} · ${transcript.segmentsCount || 0} segmen`;

  toolbar.append(left, infoSpan);

  const textArea = document.createElement('div');
  textArea.className = 'transcript-text-area';
  textArea.textContent = transcript.timestampedText || transcript.cleanText || '';

  toggleBtn.addEventListener('click', () => {
    showTimestamps = !showTimestamps;
    textArea.textContent = showTimestamps
      ? (transcript.timestampedText || transcript.cleanText || '')
      : (transcript.cleanText || transcript.timestampedText || '');
    toggleBtn.textContent = showTimestamps ? 'Teks Polos' : 'Dengan Timestamp';
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textArea.textContent);
      copyBtn.textContent = 'Tersalin!';
      setTimeout(() => { copyBtn.textContent = 'Salin Teks'; }, 1600);
    } catch {
      copyBtn.textContent = 'Gagal salin';
    }
  });

  box.append(toolbar, textArea);
  return box;
}

function getStepLabels(kind) {
  if (kind === 'transcript') {
    return ['Siapkan', 'Ambil', 'Transkrip', 'Selesai'];
  }
  return ['Siapkan', 'Unduh', 'Konversi', 'Selesai'];
}

function getStepIndex(status) {
  switch (status) {
    case 'queued':
    case 'preparing': return 0;
    case 'downloading': return 1;
    case 'converting': return 2;
    case 'completed': return 4;
    default: return -1;
  }
}

function createJobCard(job) {
  const card = document.createElement('div');
  card.className = 'job-card animate-in';
  card.dataset.jobId = job.id;

  const top = document.createElement('div');
  top.className = 'job-top';
  const title = document.createElement('div');
  title.className = 'job-title';
  const badge = document.createElement('span');
  badge.className = 'job-badge';
  top.append(title, badge);

  const stepper = document.createElement('div');
  stepper.className = 'job-stepper';
  for (const label of getStepLabels(job.kind)) {
    const item = document.createElement('div');
    item.className = 'step-item';
    const dot = document.createElement('span');
    dot.className = 'step-dot';
    const text = document.createElement('span');
    text.textContent = label;
    item.append(dot, text);
    stepper.appendChild(item);
  }

  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  track.appendChild(fill);

  const meta = document.createElement('div');
  meta.className = 'job-meta';
  const stageWrap = document.createElement('span');
  stageWrap.className = 'job-stage-wrap';
  const spinner = document.createElement('span');
  spinner.className = 'mini-spinner';
  const stageText = document.createElement('span');
  stageWrap.append(spinner, stageText);

  const metrics = document.createElement('div');
  metrics.className = 'job-metrics';
  meta.append(stageWrap, metrics);

  const footerSlot = document.createElement('div');
  footerSlot.className = 'job-footer-slot';

  card.append(top, stepper, track, meta, footerSlot);

  card._refs = {
    title,
    badge,
    stepper,
    fill,
    spinner,
    stageText,
    metrics,
    footerSlot,
    renderedFooterState: '',
  };

  return card;
}

function updateJobCard(card, job) {
  const r = card._refs;
  const isRunning = ['queued', 'preparing', 'downloading', 'converting'].includes(job.status);

  card.classList.toggle('is-running', isRunning);
  card.classList.toggle('is-completed', job.status === 'completed');
  card.classList.toggle('is-error', job.status === 'error');

  r.title.textContent = job.title || job.url;

  // Update badge only when status/format changes to keep equalizer animation unbroken
  const badgeKey = `${job.status}:${job.format}:${job.bitrate || ''}:${job.resolution || ''}`;
  if (r.badge.dataset.key !== badgeKey) {
    r.badge.dataset.key = badgeKey;
    r.badge.className = `job-badge ${job.status}`;
    r.badge.replaceChildren();
    if (isRunning) {
      const eq = document.createElement('span');
      eq.className = 'eq-bars';
      eq.setAttribute('aria-hidden', 'true');
      eq.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
      r.badge.appendChild(eq);
    }
    let formatBadge = job.format.toUpperCase();
    if (job.bitrate) formatBadge += ` ${job.bitrate}k`;
    if (job.resolution) formatBadge += ` ${job.resolution === 'best' ? 'Best' : `${job.resolution}p`}`;
    const badgeText = document.createElement('span');
    badgeText.textContent = `${formatBadge} · ${statusLabel(job.status)}`;
    r.badge.appendChild(badgeText);
  }

  // Update 4-step pipeline stepper
  const activeIdx = getStepIndex(job.status);
  const stepNodes = r.stepper.children;
  for (let i = 0; i < stepNodes.length; i++) {
    const stepEl = stepNodes[i];
    const dotEl = stepEl.firstElementChild;
    stepEl.classList.remove('done', 'active', 'error');
    if (job.status === 'error') {
      const errIdx = job.progress >= 45 ? 2 : (job.progress >= 10 ? 1 : 0);
      if (i < errIdx) {
        stepEl.classList.add('done');
        dotEl.textContent = '✓';
      } else if (i === errIdx) {
        stepEl.classList.add('error');
        dotEl.textContent = '!';
      } else {
        dotEl.textContent = '';
      }
    } else if (job.status === 'cancelled') {
      dotEl.textContent = '';
    } else if (i < activeIdx) {
      stepEl.classList.add('done');
      dotEl.textContent = '✓';
    } else if (i === activeIdx) {
      stepEl.classList.add('active');
      dotEl.textContent = '';
    } else {
      dotEl.textContent = '';
    }
  }

  // Smooth progress fill
  r.fill.className = isRunning ? 'progress-fill is-active' : 'progress-fill';
  r.fill.style.width = `${job.status === 'error' ? 100 : (job.progress || 0)}%`;
  r.fill.style.background = job.status === 'error' ? 'var(--danger)' : '';

  // Stage text & spinner
  r.spinner.classList.toggle('hidden', !isRunning);
  r.stageText.textContent = job.error ? `Error: ${job.error}` : job.stage;

  // Metrics pills
  r.metrics.replaceChildren();
  if (job.status === 'completed' && job.size) {
    const sizePill = document.createElement('span');
    sizePill.className = 'metric-pill percent';
    sizePill.textContent = formatBytes(job.size);
    r.metrics.appendChild(sizePill);
  } else {
    if (job.speed) {
      const speedPill = document.createElement('span');
      speedPill.className = 'metric-pill';
      speedPill.textContent = job.speed;
      r.metrics.appendChild(speedPill);
    }
    if (job.eta) {
      const etaPill = document.createElement('span');
      etaPill.className = 'metric-pill';
      etaPill.textContent = `ETA ${job.eta}`;
      r.metrics.appendChild(etaPill);
    }
    if (job.status !== 'error' && job.status !== 'cancelled') {
      const pctPill = document.createElement('span');
      pctPill.className = 'metric-pill percent';
      pctPill.textContent = `${job.progress || 0}%`;
      r.metrics.appendChild(pctPill);
    }
  }

  // Footer actions (cancel button while running, or preview/player/download when completed)
  const footerKey = job.status === 'completed'
    ? `completed:${job.filename || ''}`
    : (isRunning ? 'running' : job.status);

  if (r.renderedFooterState !== footerKey) {
    r.renderedFooterState = footerKey;
    r.footerSlot.replaceChildren();

    if (isRunning) {
      const actions = document.createElement('div');
      actions.className = 'job-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-danger-ghost';
      cancelBtn.textContent = 'Batalkan';
      cancelBtn.addEventListener('click', async () => {
        await fetch(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' });
      });
      actions.appendChild(cancelBtn);
      r.footerSlot.appendChild(actions);
    } else if (job.status === 'completed' && job.filename) {
      if (job.kind === 'transcript' && job.transcript) {
        r.footerSlot.appendChild(buildTranscriptPreviewBox(job.transcript));
      }

      const actions = document.createElement('div');
      actions.className = 'job-actions';

      if (job.kind !== 'transcript') {
        const isVideo = job.kind === 'video' || ['mp4', 'mkv', 'webm'].includes(job.format);
        const mediaEl = document.createElement(isVideo ? 'video' : 'audio');
        mediaEl.controls = true;
        mediaEl.preload = 'metadata';
        mediaEl.src = `/api/stream/${encodeURIComponent(job.filename)}`;
        actions.appendChild(mediaEl);
      }

      const dlLink = document.createElement('a');
      dlLink.className = 'btn-download';
      dlLink.href = `/api/download/${encodeURIComponent(job.filename)}`;
      dlLink.download = job.filename;
      dlLink.textContent = `Download ${job.format.toUpperCase()}`;

      actions.appendChild(dlLink);
      r.footerSlot.appendChild(actions);
    }
  }
}

function renderJobs() {
  const jobs = Array.from(state.jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
  els.activeJobsSection.classList.toggle('hidden', jobs.length === 0);

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    let card = els.jobsList.querySelector(`[data-job-id="${CSS.escape(job.id)}"]`);
    if (!card) {
      card = createJobCard(job);
      state.seenJobIds.add(job.id);
      const refNode = els.jobsList.children[i] || null;
      els.jobsList.insertBefore(card, refNode);
    }
    updateJobCard(card, job);
  }
}

function statusLabel(status) {
  switch (status) {
    case 'queued': return 'Antri';
    case 'preparing': return 'Menyiapkan';
    case 'downloading': return 'Mengunduh';
    case 'converting': return 'Memproses';
    case 'completed': return 'Selesai';
    case 'error': return 'Gagal';
    case 'cancelled': return 'Dibatalkan';
    default: return status;
  }
}

async function loadHistory() {
  try {
    const res = await fetch('/api/history');
    const data = await res.json();
    if (!data.ok) return;

    const files = data.files || [];
    els.historyList.replaceChildren();

    if (files.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Belum ada file yang dikonversi.';
      els.historyList.appendChild(empty);
      return;
    }

    let idx = 0;
    for (const file of files) {
      const item = document.createElement('div');
      item.className = 'history-item scroll-reveal';
      item.style.transitionDelay = `${Math.min(idx * 40, 200)}ms`;
      idx += 1;

      const row = document.createElement('div');
      row.className = 'history-row';

      const info = document.createElement('div');
      info.className = 'history-info';

      const name = document.createElement('div');
      name.className = 'history-name';
      name.textContent = file.filename;

      const sub = document.createElement('div');
      sub.className = 'history-sub';
      sub.textContent = `${file.ext.toUpperCase()} · ${formatBytes(file.size)} · ${formatTimeAgo(file.createdAt)}`;

      info.append(name, sub);

      const actions = document.createElement('div');
      actions.className = 'history-actions';

      const isTranscript = file.kind === 'transcript' || ['txt', 'srt', 'vtt', 'json'].includes(file.ext);
      const isVideo = file.kind === 'video' || ['mp4', 'mkv', 'webm', 'mov'].includes(file.ext);

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn-ghost btn-sm';
      playBtn.textContent = isTranscript ? 'Lihat Teks' : 'Putar';

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn-download';
      dlBtn.href = `/api/download/${encodeURIComponent(file.filename)}`;
      dlBtn.download = file.filename;
      dlBtn.textContent = 'Download';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-ghost';
      delBtn.textContent = 'Hapus';

      actions.append(playBtn, dlBtn, delBtn);
      row.append(info, actions);
      item.appendChild(row);

      let previewNode = null;
      playBtn.addEventListener('click', async () => {
        if (previewNode) {
          previewNode.remove();
          previewNode = null;
          playBtn.textContent = isTranscript ? 'Lihat Teks' : 'Putar';
          return;
        }

        if (isTranscript) {
          playBtn.disabled = true;
          try {
            const trRes = await fetch(`/api/transcript/${encodeURIComponent(file.filename)}`);
            const trData = await trRes.json();
            if (trData.ok) {
              const box = document.createElement('div');
              box.className = 'transcript-preview-box';
              const toolbar = document.createElement('div');
              toolbar.className = 'transcript-toolbar';
              const copyBtn = document.createElement('button');
              copyBtn.type = 'button';
              copyBtn.className = 'btn-inline btn-inspect';
              copyBtn.textContent = 'Salin Teks';
              copyBtn.addEventListener('click', async () => {
                await navigator.clipboard.writeText(trData.content || '');
                copyBtn.textContent = 'Tersalin!';
                setTimeout(() => { copyBtn.textContent = 'Salin Teks'; }, 1600);
              });
              toolbar.appendChild(copyBtn);
              const pre = document.createElement('div');
              pre.className = 'transcript-text-area';
              pre.textContent = trData.content || '';
              box.append(toolbar, pre);
              previewNode = box;
              item.appendChild(box);
              playBtn.textContent = 'Tutup';
            }
          } finally {
            playBtn.disabled = false;
          }
          return;
        }

        const media = document.createElement(isVideo ? 'video' : 'audio');
        media.className = isVideo ? 'history-video' : 'history-player';
        media.controls = true;
        media.autoplay = true;
        media.src = `/api/stream/${encodeURIComponent(file.filename)}`;
        previewNode = media;
        item.appendChild(media);
        playBtn.textContent = 'Tutup';
      });

      delBtn.addEventListener('click', async () => {
        delBtn.disabled = true;
        await fetch(`/api/history/${encodeURIComponent(file.filename)}`, { method: 'DELETE' });
        loadHistory();
      });

      els.historyList.appendChild(item);
      observeRevealElement(item);
    }
  } catch {
    // Ignore history refresh failure
  }
}

els.refreshHistoryBtn.addEventListener('click', loadHistory);

els.openFolderBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/open-folder', { method: 'POST' });
  } catch {
    // Ignore
  }
});

// Hide desktop-only "Buka Folder" when accessed remotely; show "Server" inside Android Cloud APK
const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
if (!isLocalHost) {
  els.openFolderBtn.classList.add('hidden');
  if (window.innerWidth <= 680) {
    els.mobileGuideBtn.classList.add('hidden');
  }
}

if (window.AnsConvertBridge && typeof window.AnsConvertBridge.openSettings === 'function') {
  els.serverSettingsBtn.classList.remove('hidden');
  els.serverSettingsBtn.addEventListener('click', () => {
    window.AnsConvertBridge.openSettings();
  });
}

// Mobile (Android & iPhone) QR modal
els.mobileGuideBtn.addEventListener('click', async () => {
  els.mobileModal.classList.remove('hidden');
  els.mobileLanUrl.value = 'Memuat alamat Wi-Fi...';
  try {
    const res = await fetch('/api/network-info');
    const data = await res.json();
    if (data.ok) {
      els.mobileLanUrl.value = data.primaryUrl;
      els.mobileQrImg.src = data.qrDataUrl;
    }
  } catch {
    els.mobileLanUrl.value = 'Gagal membaca IP Wi-Fi';
  }
});

els.mobileTabSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mobile-tab]');
  if (!btn) return;
  const target = btn.dataset.mobileTab;
  els.mobileTabSwitch.querySelectorAll('.mode-tab').forEach((t) => {
    const active = t === btn;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  els.androidTabPanel.classList.toggle('hidden', target !== 'android');
  els.iosTabPanel.classList.toggle('hidden', target !== 'ios');
});

els.closeMobileModalBtn.addEventListener('click', () => {
  els.mobileModal.classList.add('hidden');
});

els.mobileModal.addEventListener('click', (e) => {
  if (e.target === els.mobileModal) {
    els.mobileModal.classList.add('hidden');
  }
});

els.copyMobileUrlBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.mobileLanUrl.value);
    els.copyMobileUrlBtn.textContent = 'Tersalin!';
    setTimeout(() => { els.copyMobileUrlBtn.textContent = 'Salin'; }, 1600);
  } catch {
    els.mobileLanUrl.select();
  }
});

// PWA Service Worker & Android Install Prompt
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  els.installPwaBtn.classList.remove('hidden');
});

els.installPwaBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  els.installPwaBtn.classList.add('hidden');
});

// Handle links shared into AnsConvert via Android Share Target (?url=...&text=...)
const sharedParams = new URLSearchParams(window.location.search);
const sharedRaw = sharedParams.get('url') || sharedParams.get('text') || '';
if (sharedRaw) {
  const urlMatch = sharedRaw.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    els.urlInput.value = urlMatch[0];
    setTimeout(() => inspectLink(), 150);
  }
}

// Scroll animations: progress bar, subtle parallax, scroll-reveal, and scroll-to-top
const revealObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      }
    }, { threshold: 0.08, rootMargin: '0px 0px -20px 0px' })
  : null;

function observeRevealElement(el) {
  if (!el) return;
  if (!revealObserver) {
    el.classList.add('is-visible');
    return;
  }
  revealObserver.observe(el);
}

let scrollRafPending = false;
function updateScrollEffects() {
  scrollRafPending = false;
  const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
  const docHeight = document.documentElement.scrollHeight - window.innerHeight;
  const ratio = docHeight > 0 ? Math.min(1, Math.max(0, scrollTop / docHeight)) : 0;

  if (els.scrollProgressBar) {
    els.scrollProgressBar.style.transform = `scaleX(${ratio})`;
  }
  document.documentElement.style.setProperty('--scroll-p', ratio.toFixed(4));
  if (els.scrollTopBtn) {
    els.scrollTopBtn.classList.toggle('is-visible', scrollTop > 200);
  }
}

window.addEventListener('scroll', () => {
  if (!scrollRafPending) {
    scrollRafPending = true;
    window.requestAnimationFrame(updateScrollEffects);
  }
}, { passive: true });

if (els.scrollTopBtn) {
  els.scrollTopBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

updateScrollEffects();

init();
