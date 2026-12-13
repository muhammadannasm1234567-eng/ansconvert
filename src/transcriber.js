const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const ROOT_DIR = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(ROOT_DIR, 'models');

const WHISPER_MODELS = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
};

const LANGUAGE_MAP = {
  auto: null,
  id: 'indonesian',
  en: 'english',
  ms: 'malay',
  ja: 'japanese',
  ko: 'korean',
  ar: 'arabic',
  zh: 'chinese',
  es: 'spanish',
  fr: 'french',
};

const ISO_TO_WHISPER = {
  id: 'indonesian',
  ind: 'indonesian',
  en: 'english',
  eng: 'english',
  ms: 'malay',
  msa: 'malay',
  ja: 'japanese',
  jpn: 'japanese',
  ko: 'korean',
  kor: 'korean',
  ar: 'arabic',
  ara: 'arabic',
  zh: 'chinese',
  zho: 'chinese',
  es: 'spanish',
  spa: 'spanish',
  fr: 'french',
  fra: 'french',
};

const pipelineCache = new Map();

function ensureModelsDir() {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
}

function parseVttTimestamp(ts) {
  const parts = ts.trim().replace(',', '.').split(':');
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  return 0;
}

function formatSrtTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function formatVttTime(seconds) {
  return formatSrtTime(seconds).replace(',', '.');
}

function formatReadableTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function parseVttToSegments(vttText) {
  const blocks = vttText.replace(/\r\n/g, '\n').split(/\n{2,}/);
  const rawSegments = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx === -1) continue;

    const timingLine = lines[timingIdx];
    const [startRaw, endRaw] = timingLine.split('-->').map((part) => part.trim().split(/\s+/)[0]);
    const start = parseVttTimestamp(startRaw);
    const end = parseVttTimestamp(endRaw);

    const textLines = lines
      .slice(timingIdx + 1)
      .map((l) => decodeHtmlEntities(l.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const text = textLines.join(' ').trim();
    if (!text) continue;

    // Skip tiny rolling-caption duplicates from YouTube auto-subs
    const prev = rawSegments[rawSegments.length - 1];
    if (prev) {
      if (prev.text === text) continue;
      if (text.startsWith(prev.text) && end - start <= 1.2 && prev.end >= start - 0.5) {
        prev.text = text;
        prev.end = Math.max(prev.end, end);
        continue;
      }
      if (prev.text.endsWith(text)) continue;
    }

    rawSegments.push({ start, end: Math.max(end, start + 0.5), text });
  }

  return rawSegments;
}

function buildTranscriptOutputs(segments, meta = {}) {
  const cleanText = segments.map((s) => s.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const timestampedText = segments
    .map((s) => `[${formatReadableTime(s.start)} - ${formatReadableTime(s.end)}] ${s.text.trim()}`)
    .join('\n');

  const srt = segments
    .map((s, i) => `${i + 1}\n${formatSrtTime(s.start)} --> ${formatSrtTime(s.end)}\n${s.text.trim()}`)
    .join('\n\n');

  const vttBody = segments
    .map((s) => `${formatVttTime(s.start)} --> ${formatVttTime(s.end)}\n${s.text.trim()}`)
    .join('\n\n');
  const vtt = `WEBVTT\n\n${vttBody}`;

  const json = JSON.stringify({
    title: meta.title || '',
    url: meta.url || '',
    source: meta.source || '',
    language: meta.language || '',
    text: cleanText,
    segments,
  }, null, 2);

  return {
    txt: timestampedText || cleanText,
    cleanText,
    timestampedText,
    srt,
    vtt,
    json,
    segments,
  };
}

async function decodeToFloat32Pcm(mediaPath) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let stderr = '';
    const ff = spawn(ffmpegPath, [
      '-i', mediaPath,
      '-vn',
      '-ar', '16000',
      '-ac', '1',
      '-f', 'f32le',
      'pipe:1',
    ], { windowsHide: true });

    ff.stdout.on('data', (d) => chunks.push(d));
    ff.stderr.on('data', (d) => { stderr += d.toString(); });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Gagal memproses audio dengan ffmpeg: ${stderr.split('\n').pop()}`));
        return;
      }
      const buf = Buffer.concat(chunks);
      const float32 = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
      resolve(float32);
    });
  });
}

async function getWhisperPipeline(modelKey, onProgress) {
  ensureModelsDir();
  const modelId = WHISPER_MODELS[modelKey] || WHISPER_MODELS.base;
  if (pipelineCache.has(modelId)) {
    return pipelineCache.get(modelId);
  }

  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = MODELS_DIR;
  env.allowLocalModels = true;

  const loaderPromise = pipeline('automatic-speech-recognition', modelId, {
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    device: 'cpu',
    progress_callback: (info) => {
      if (typeof onProgress === 'function' && info && info.status === 'progress' && typeof info.progress === 'number') {
        onProgress(Math.round(info.progress), info.file || '');
      }
    },
  }).catch((err) => {
    pipelineCache.delete(modelId);
    throw err;
  });

  pipelineCache.set(modelId, loaderPromise);
  return loaderPromise;
}

function resolveWhisperLanguage(langCode, detectedIso) {
  if (langCode && langCode !== 'auto' && LANGUAGE_MAP[langCode]) {
    return LANGUAGE_MAP[langCode];
  }
  if (detectedIso) {
    const base = String(detectedIso).split('-')[0].toLowerCase();
    if (ISO_TO_WHISPER[base]) return ISO_TO_WHISPER[base];
  }
  // Fallback to Indonesian for auto when metadata doesn't specify language
  return 'indonesian';
}

async function transcribeWithWhisper({
  mediaPath,
  modelKey = 'base',
  language = 'id',
  detectedLanguageIso = '',
  onStage,
}) {
  if (typeof onStage === 'function') {
    onStage({ stage: `Memuat model Whisper AI (${modelKey})...`, progress: 45 });
  }

  const transcriber = await getWhisperPipeline(modelKey, (pct) => {
    if (typeof onStage === 'function') {
      const mapped = Math.min(68, Math.max(45, Math.round(45 + pct * 0.23)));
      onStage({ stage: `Mengunduh model Whisper AI (${pct}%)...`, progress: mapped });
    }
  });

  if (typeof onStage === 'function') {
    onStage({ stage: 'Mengonversi audio ke PCM 16kHz...', progress: 70 });
  }
  const audio = await decodeToFloat32Pcm(mediaPath);
  if (!audio || audio.length < 1600) {
    throw new Error('Audio terlalu pendek atau tidak memiliki suara untuk ditranskrip.');
  }

  const whisperLang = resolveWhisperLanguage(language, detectedLanguageIso);
  if (typeof onStage === 'function') {
    onStage({ stage: `Mentranskrip ucapan (${whisperLang})...`, progress: 78 });
  }

  const result = await transcriber(audio, {
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
    language: whisperLang,
    task: 'transcribe',
  });

  const chunks = Array.isArray(result.chunks) && result.chunks.length
    ? result.chunks
    : [{ timestamp: [0, Math.round(audio.length / 16000)], text: result.text || '' }];

  const segments = chunks
    .map((c) => {
      const start = Array.isArray(c.timestamp) && typeof c.timestamp[0] === 'number' ? c.timestamp[0] : 0;
      const end = Array.isArray(c.timestamp) && typeof c.timestamp[1] === 'number' ? c.timestamp[1] : start + 4;
      return {
        start,
        end: Math.max(end, start + 0.5),
        text: (c.text || '').trim(),
      };
    })
    .filter((s) => s.text);

  if (!segments.length) {
    throw new Error('Tidak ada ucapan yang terdeteksi di dalam audio.');
  }

  return {
    segments,
    language: whisperLang,
    source: `Whisper AI (${modelKey})`,
  };
}

function getSubtitleLangCandidates(languageCode) {
  if (languageCode && languageCode !== 'auto') {
    return `${languageCode},${languageCode}-orig,en,en-orig`;
  }
  return 'id,id-orig,en,en-orig,ms,ja,ko';
}

function tryExtractSubtitles({ ytDlpPath, baseArgs, url, tempPrefix, downloadsDir, language }) {
  return new Promise((resolve) => {
    const outTemplate = path.join(downloadsDir, `${tempPrefix}.sub.%(ext)s`);
    const args = [
      ...baseArgs,
      '--skip-download',
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      getSubtitleLangCandidates(language),
      '--sub-format',
      'vtt/srt/best',
      '--convert-subs',
      'vtt',
      '--print',
      'before_dl:MEDIA_TITLE:%(title)s',
      '--print',
      'before_dl:MEDIA_LANG:%(language)s',
      '-o',
      outTemplate,
      url,
    ];

    const proc = spawn(ytDlpPath, args, { windowsHide: true });
    let stdout = '';
    let title = '';
    let detectedLang = '';

    const timer = setTimeout(() => {
      proc.kill();
      resolve({ found: false, title, detectedLang });
    }, 30000);

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ found: false, title, detectedLang });
    });

    proc.on('close', () => {
      clearTimeout(timer);
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.startsWith('MEDIA_TITLE:')) {
          title = trimmed.slice('MEDIA_TITLE:'.length).trim();
        } else if (trimmed.startsWith('MEDIA_LANG:')) {
          const val = trimmed.slice('MEDIA_LANG:'.length).trim();
          if (val && val !== 'NA' && val !== 'None') detectedLang = val;
        }
      }

      const files = fs.readdirSync(downloadsDir)
        .filter((f) => f.startsWith(`${tempPrefix}.sub.`) && f.endsWith('.vtt'));

      if (!files.length) {
        resolve({ found: false, title, detectedLang });
        return;
      }

      // Prefer exact requested language file if multiple downloaded
      let chosen = files[0];
      if (language && language !== 'auto') {
        const preferred = files.find((f) => f.includes(`.${language}.`));
        if (preferred) chosen = preferred;
      }

      const vttContent = fs.readFileSync(path.join(downloadsDir, chosen), 'utf8');
      const segments = parseVttToSegments(vttContent);
      if (!segments.length) {
        resolve({ found: false, title, detectedLang });
        return;
      }

      const langMatch = chosen.match(/\.([a-zA-Z-]+)\.vtt$/);
      resolve({
        found: true,
        title,
        detectedLang: (langMatch && langMatch[1]) || detectedLang || language,
        segments,
        source: 'Subtitle / Caption Asli',
      });
    });
  });
}

module.exports = {
  buildTranscriptOutputs,
  parseVttToSegments,
  transcribeWithWhisper,
  tryExtractSubtitles,
};
