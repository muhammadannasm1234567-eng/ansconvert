const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const ffmpegPath = require('ffmpeg-static');
const {
  buildTranscriptOutputs,
  transcribeWithWhisper,
  tryExtractSubtitles,
} = require('./transcriber');

const ROOT_DIR = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT_DIR, 'bin');
const DOWNLOADS_DIR = path.join(ROOT_DIR, 'downloads');
const COOKIES_FILE = path.join(ROOT_DIR, 'cookies.txt');
const YTDLP_EXE = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

const SUPPORTED_FORMATS = {
  mp3: { kind: 'audio', ext: 'mp3', codec: 'mp3', label: 'MP3', lossy: true, embedThumb: true },
  m4a: { kind: 'audio', ext: 'm4a', codec: 'm4a', label: 'M4A (AAC)', lossy: true, embedThumb: true },
  wav: { kind: 'audio', ext: 'wav', codec: 'wav', label: 'WAV (Lossless)', lossy: false, embedThumb: false },
  opus: { kind: 'audio', ext: 'opus', codec: 'opus', label: 'OPUS', lossy: true, embedThumb: false },
  flac: { kind: 'audio', ext: 'flac', codec: 'flac', label: 'FLAC (Lossless)', lossy: false, embedThumb: true },
  mp4: { kind: 'video', ext: 'mp4', label: 'MP4 Video', lossy: false, embedThumb: true },
  mkv: { kind: 'video', ext: 'mkv', label: 'MKV Video', lossy: false, embedThumb: true },
  webm: { kind: 'video', ext: 'webm', label: 'WEBM Video', lossy: false, embedThumb: false },
  txt: { kind: 'transcript', ext: 'txt', label: 'Teks (.TXT)', lossy: false, embedThumb: false },
  srt: { kind: 'transcript', ext: 'srt', label: 'Subtitle (.SRT)', lossy: false, embedThumb: false },
  vtt: { kind: 'transcript', ext: 'vtt', label: 'WebVTT (.VTT)', lossy: false, embedThumb: false },
  json: { kind: 'transcript', ext: 'json', label: 'JSON (.JSON)', lossy: false, embedThumb: false },
};

const VALID_BITRATES = ['320', '256', '192', '128'];
const VALID_RESOLUTIONS = ['best', '1080', '720', '480', '360'];
const VALID_COOKIE_BROWSERS = ['chrome', 'edge', 'firefox', 'brave', 'opera', 'vivaldi'];

function ensureDirs() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
}

function sanitizeFilename(name) {
  return (name || 'media')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'media';
}

function validateUrl(rawInput) {
  if (typeof rawInput !== 'string') return null;
  let trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Extract URL if user pasted share text from TikTok/Instagram mobile app
  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    trimmed = urlMatch[0];
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function detectPlatform(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube';
    if (host.includes('tiktok.com')) return 'tiktok';
    if (host.includes('instagram.com') || host.includes('instagr.am')) return 'instagram';
    if (host.includes('facebook.com') || host.includes('fb.watch') || host.includes('fb.com')) return 'facebook';
    if (host.includes('twitter.com') || host.includes('x.com')) return 'twitter';
    if (host.includes('soundcloud.com')) return 'soundcloud';
    return 'other';
  } catch {
    return 'other';
  }
}

function humanizeError(rawError, platform) {
  const text = (rawError || '').replace(/^ERROR:\s*/i, '').trim();
  const lower = text.toLowerCase();

  if (lower.includes('could not copy chrome cookie') || (lower.includes('permission denied') && lower.includes('cookie'))) {
    return 'Browser sedang terbuka sehingga cookies terkunci. Tutup Chrome/Edge terlebih dahulu, gunakan Firefox, atau masukkan cookies.txt di Opsi Lanjutan.';
  }
  if (lower.includes('login required') || lower.includes('rate-limit reached') || (lower.includes('requested content is not available') && platform === 'instagram')) {
    return 'Instagram meminta login/cookies untuk link ini. Buka Opsi Lanjutan lalu pilih Cookies Browser (misalnya Firefox) atau tempel cookies.txt.';
  }
  if (lower.includes('no video formats found') || lower.includes('there is no video in this post')) {
    return 'Postingan ini tidak memiliki video/audio (kemungkinan hanya berupa foto/gambar).';
  }
  if (lower.includes('private video') || lower.includes('this post is private') || lower.includes('account is private')) {
    return 'Konten bersifat privat dan tidak dapat diunduh tanpa akses cookies akun yang bersangkutan.';
  }
  if (lower.includes('unable to extract') && platform === 'tiktok') {
    return 'Gagal mengambil stream TikTok. Pastikan link video publik valid (bukan link foto/live) atau coba lagi dengan cookies di Opsi Lanjutan.';
  }
  return text || 'Terjadi kesalahan saat memproses link.';
}

function parseTimestampToSeconds(value) {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  const parts = trimmed.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return NaN;
  const nums = parts.map(Number);
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return NaN;
  if (parts.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

function downloadFileFollowingRedirects(url, destPath, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'AnsConvert/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (maxRedirects <= 0) {
          reject(new Error('Too many redirects while downloading yt-dlp'));
          return;
        }
        res.resume();
        downloadFileFollowingRedirects(res.headers.location, destPath, maxRedirects - 1)
          .then(resolve)
          .catch(reject);
        return;
      }

      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Failed to download yt-dlp (HTTP ${res.statusCode})`));
        return;
      }

      const tempPath = `${destPath}.tmp`;
      const fileStream = fs.createWriteStream(tempPath);
      res.pipe(fileStream);

      fileStream.on('finish', () => {
        fileStream.close(() => {
          fs.renameSync(tempPath, destPath);
          if (process.platform !== 'win32') {
            fs.chmodSync(destPath, 0o755);
          }
          resolve(destPath);
        });
      });

      fileStream.on('error', (err) => {
        fs.rmSync(tempPath, { force: true });
        reject(err);
      });
    });

    req.on('error', reject);
  });
}

let ensureBinaryPromise = null;

async function ensureYtDlpBinary() {
  ensureDirs();
  if (fs.existsSync(YTDLP_EXE) && fs.statSync(YTDLP_EXE).size > 1_000_000) {
    return YTDLP_EXE;
  }
  if (!ensureBinaryPromise) {
    const filename = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${filename}`;
    ensureBinaryPromise = downloadFileFollowingRedirects(downloadUrl, YTDLP_EXE).finally(() => {
      ensureBinaryPromise = null;
    });
  }
  return ensureBinaryPromise;
}

function hasCookiesFile() {
  return fs.existsSync(COOKIES_FILE) && fs.statSync(COOKIES_FILE).size > 0;
}

function saveCookiesContent(content) {
  const trimmed = (content || '').trim();
  if (!trimmed) {
    if (fs.existsSync(COOKIES_FILE)) fs.unlinkSync(COOKIES_FILE);
    return false;
  }
  fs.writeFileSync(COOKIES_FILE, `${trimmed}\n`, 'utf8');
  return true;
}

function getBaseYtDlpArgs({ url = '', cookiesBrowser = '' } = {}) {
  const args = [
    '--no-warnings',
    '--no-playlist',
    '--ffmpeg-location',
    ffmpegPath,
  ];

  // Use Node.js runtime for YouTube JS challenges without needing Python
  if (process.execPath && !process.execPath.toLowerCase().includes('electron')) {
    args.push('--js-runtimes', `node:${process.execPath}`);
  } else {
    args.push('--js-runtimes', 'node');
  }

  // Spoof modern browser TLS fingerprint for TikTok, Instagram, Facebook, X/Twitter
  const platform = detectPlatform(url);
  if (['tiktok', 'instagram', 'facebook', 'twitter'].includes(platform)) {
    args.push('--impersonate', 'chrome');
  }

  // Optional cookies support (helpful for Instagram Reels/private links)
  const cleanBrowser = String(cookiesBrowser || '').toLowerCase().trim();
  if (cleanBrowser === 'file' && hasCookiesFile()) {
    args.push('--cookies', COOKIES_FILE);
  } else if (VALID_COOKIE_BROWSERS.includes(cleanBrowser)) {
    args.push('--cookies-from-browser', cleanBrowser);
  } else if (!cleanBrowser && platform === 'instagram' && hasCookiesFile()) {
    args.push('--cookies', COOKIES_FILE);
  }

  return args;
}

async function inspectUrl(rawUrl, options = {}) {
  const validUrl = validateUrl(rawUrl);
  if (!validUrl) {
    throw new Error('Link tidak valid. Pastikan berisi URL http:// atau https://');
  }

  const platform = detectPlatform(validUrl);
  const ytDlpPath = await ensureYtDlpBinary();
  const args = [
    ...getBaseYtDlpArgs({ url: validUrl, cookiesBrowser: options.cookiesBrowser }),
    '--dump-single-json',
    '--skip-download',
    validUrl,
  ];

  return new Promise((resolve, reject) => {
    const proc = spawn(ytDlpPath, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('Waktu habis saat mengambil info link.'));
    }, 35000);

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Gagal menjalankan yt-dlp: ${err.message}`));
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const rawErr = stderr.trim().split('\n').reverse().find((l) => l.includes('ERROR:')) || stderr.trim().split('\n').pop();
        reject(new Error(humanizeError(rawErr, platform)));
        return;
      }

      try {
        const info = JSON.parse(stdout);
        resolve({
          id: info.id || '',
          title: (info.title || 'Media Tanpa Judul').replace(/[\r\n]+/g, ' ').trim(),
          uploader: info.uploader || info.channel || info.creator || info.artist || 'Tidak diketahui',
          duration: typeof info.duration === 'number' ? info.duration : null,
          durationString: typeof info.duration === 'number' ? formatDuration(info.duration) : (info.duration_string || ''),
          thumbnail: info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.length ? info.thumbnails[info.thumbnails.length - 1].url : ''),
          platform: info.extractor_key || info.extractor || platform,
          webpageUrl: info.webpage_url || validUrl,
        });
      } catch {
        reject(new Error('Gagal membaca metadata dari link tersebut.'));
      }
    });
  });
}

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || Number.isNaN(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

class ConversionManager extends EventEmitter {
  constructor() {
    super();
    ensureDirs();
    this.jobs = new Map();
    this.processes = new Map();
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  listHistory() {
    ensureDirs();
    const files = fs.readdirSync(DOWNLOADS_DIR)
      .filter((f) => !f.endsWith('.part') && !f.endsWith('.ytdl') && !f.startsWith('temp_'))
      .map((filename) => {
        const fullPath = path.join(DOWNLOADS_DIR, filename);
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) return null;
        const ext = path.extname(filename).slice(1).toLowerCase();
        const fmt = SUPPORTED_FORMATS[ext];
        return {
          filename,
          ext,
          kind: fmt ? fmt.kind : (['mp4', 'mkv', 'webm', 'mov'].includes(ext) ? 'video' : (['txt', 'srt', 'vtt', 'json'].includes(ext) ? 'transcript' : 'audio')),
          size: stat.size,
          createdAt: stat.mtimeMs,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 30);

    return files;
  }

  deleteFile(filename) {
    const safeName = path.basename(filename);
    const target = path.join(DOWNLOADS_DIR, safeName);
    if (!target.startsWith(DOWNLOADS_DIR) || !fs.existsSync(target)) {
      return false;
    }
    fs.unlinkSync(target);
    return true;
  }

  async startConversion({
    url,
    format = 'mp3',
    bitrate = '320',
    resolution = '1080',
    embedThumbnail = true,
    startTime = '',
    endTime = '',
    cookiesBrowser = '',
    transcriptMethod = 'auto',
    transcriptLang = 'id',
    whisperModel = 'base',
    titleHint = '',
  }) {
    const validUrl = validateUrl(url);
    if (!validUrl) {
      throw new Error('Link tidak valid. Pastikan berisi URL http:// atau https://');
    }

    const fmtKey = String(format).toLowerCase();
    const fmt = SUPPORTED_FORMATS[fmtKey];
    if (!fmt) {
      throw new Error(`Format "${format}" tidak didukung.`);
    }

    const safeBitrate = VALID_BITRATES.includes(String(bitrate)) ? String(bitrate) : '192';
    const safeResolution = VALID_RESOLUTIONS.includes(String(resolution)) ? String(resolution) : '1080';

    const startSec = parseTimestampToSeconds(startTime);
    const endSec = parseTimestampToSeconds(endTime);
    if (Number.isNaN(startSec) || Number.isNaN(endSec)) {
      throw new Error('Format waktu potong tidak valid. Gunakan mm:ss atau detik.');
    }
    if (startSec !== null && endSec !== null && endSec <= startSec) {
      throw new Error('Waktu selesai harus lebih besar dari waktu mulai.');
    }

    const platform = detectPlatform(validUrl);
    const jobId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const defaultTitle = fmt.kind === 'video'
      ? 'Memproses video...'
      : (fmt.kind === 'transcript' ? 'Memproses transkrip...' : 'Memproses audio...');

    const job = {
      id: jobId,
      url: validUrl,
      platform,
      kind: fmt.kind,
      format: fmtKey,
      bitrate: fmt.kind === 'audio' && fmt.lossy ? safeBitrate : null,
      resolution: fmt.kind === 'video' ? safeResolution : null,
      status: 'queued',
      stage: 'Menyiapkan proses...',
      progress: 0,
      speed: '',
      eta: '',
      title: titleHint || defaultTitle,
      filename: null,
      size: null,
      transcript: null,
      error: null,
      createdAt: Date.now(),
    };

    this.jobs.set(jobId, job);
    if (fmt.kind === 'transcript') {
      this._runTranscriptJob(job, {
        fmt,
        startSec,
        endSec,
        cookiesBrowser,
        transcriptMethod,
        transcriptLang,
        whisperModel,
      });
    } else {
      this._runJob(job, {
        fmt,
        safeBitrate,
        safeResolution,
        embedThumbnail: Boolean(embedThumbnail),
        startSec,
        endSec,
        cookiesBrowser,
        allowThumbRetry: true,
      });
    }
    return job;
  }

  async _runTranscriptJob(job, options) {
    const { fmt, startSec, endSec, cookiesBrowser, transcriptMethod, transcriptLang, whisperModel } = options;
    const tempPrefix = `temp_${job.id}`;

    try {
      this._updateJob(job, { status: 'preparing', stage: 'Memeriksa engine transkrip...', progress: 5 });
      const ytDlpPath = await ensureYtDlpBinary();
      if (job.status === 'cancelled') return;

      const baseArgs = getBaseYtDlpArgs({ url: job.url, cookiesBrowser });
      let resultData = null;
      let detectedTitle = '';
      let detectedLangIso = '';

      // Step 1: Try native captions/subtitles first if method is 'auto' and no trim range is set
      if (transcriptMethod !== 'whisper' && startSec === null && endSec === null) {
        this._updateJob(job, { status: 'downloading', stage: 'Mencari subtitle/caption bawaan...', progress: 14 });
        const subRes = await tryExtractSubtitles({
          ytDlpPath,
          baseArgs,
          url: job.url,
          tempPrefix,
          downloadsDir: DOWNLOADS_DIR,
          language: transcriptLang,
        });
        if (job.status === 'cancelled') {
          this._cleanupTempFiles(tempPrefix);
          return;
        }
        if (subRes.title) {
          detectedTitle = subRes.title.replace(/[\r\n]+/g, ' ').trim();
          this._updateJob(job, { title: detectedTitle });
        }
        if (subRes.detectedLang) {
          detectedLangIso = subRes.detectedLang;
        }
        if (subRes.found) {
          resultData = {
            segments: subRes.segments,
            language: subRes.detectedLang,
            source: subRes.source,
          };
        }
      }

      // Step 2: Run local Whisper AI on audio if no subtitle was found or Whisper was explicitly chosen
      if (!resultData) {
        this._updateJob(job, { status: 'downloading', stage: 'Mengunduh audio untuk transkrip Whisper AI...', progress: 18 });
        const wavTemplate = path.join(DOWNLOADS_DIR, `${tempPrefix}.%(title).80s.%(ext)s`);
        const dlArgs = [
          ...baseArgs,
          '--newline',
          '--progress',
          '--extract-audio',
          '--audio-format',
          'wav',
        ];

        if (startSec !== null || endSec !== null) {
          const startStr = startSec !== null ? String(startSec) : '0';
          const endStr = endSec !== null ? String(endSec) : 'inf';
          dlArgs.push('--download-sections', `*${startStr}-${endStr}`);
          dlArgs.push('--force-keyframes-at-cuts');
        }

        dlArgs.push(
          '--print',
          'after_move:FINAL_PATH:%(filepath)s',
          '--print',
          'before_dl:MEDIA_TITLE:%(title)s',
          '--print',
          'before_dl:MEDIA_LANG:%(language)s',
          '-o',
          wavTemplate,
          job.url
        );

        const wavPath = await new Promise((resolve, reject) => {
          const proc = spawn(ytDlpPath, dlArgs, { windowsHide: true });
          this.processes.set(job.id, proc);
          let finalPath = null;
          let stderrLines = [];
          let stdoutBuffer = '';

          const handleLine = (line) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            if (trimmed.startsWith('MEDIA_TITLE:')) {
              const t = trimmed.slice('MEDIA_TITLE:'.length).trim().replace(/[\r\n]+/g, ' ');
              if (t) {
                detectedTitle = t;
                this._updateJob(job, { title: t });
              }
              return;
            }
            if (trimmed.startsWith('MEDIA_LANG:')) {
              const langVal = trimmed.slice('MEDIA_LANG:'.length).trim();
              if (langVal && langVal !== 'NA' && langVal !== 'None') detectedLangIso = langVal;
              return;
            }
            if (trimmed.startsWith('FINAL_PATH:')) {
              finalPath = trimmed.slice('FINAL_PATH:'.length).trim();
              return;
            }
            const dlMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
            if (dlMatch) {
              const pct = Math.min(42, Math.max(18, Math.round(18 + (parseFloat(dlMatch[1]) * 0.24))));
              this._updateJob(job, {
                status: 'downloading',
                stage: `Mengunduh audio untuk transkrip... ${dlMatch[1]}%`,
                progress: pct,
              });
            }
          };

          proc.stdout.on('data', (c) => {
            stdoutBuffer += c.toString();
            const lines = stdoutBuffer.split(/\r?\n/);
            stdoutBuffer = lines.pop() || '';
            lines.forEach(handleLine);
          });
          proc.stderr.on('data', (c) => {
            c.toString().split(/\r?\n/).forEach((l) => {
              const trimmed = l.trim();
              if (trimmed) {
                stderrLines.push(trimmed);
                handleLine(trimmed);
              }
            });
          });
          proc.on('error', reject);
          proc.on('close', (code) => {
            this.processes.delete(job.id);
            if (stdoutBuffer) handleLine(stdoutBuffer);
            if (job.status === 'cancelled') {
              reject(new Error('CANCELLED'));
              return;
            }
            if (code !== 0) {
              const errLine = stderrLines.reverse().find((l) => l.startsWith('ERROR:')) || stderrLines[0] || 'Gagal mengunduh audio.';
              reject(new Error(humanizeError(errLine, job.platform)));
              return;
            }
            const located = this._locateOutputFile(finalPath, tempPrefix, 'wav');
            if (!located) {
              reject(new Error('File audio sementara tidak ditemukan.'));
              return;
            }
            resolve(located);
          });
        });

        if (job.status === 'cancelled') {
          this._cleanupTempFiles(tempPrefix);
          return;
        }

        this._updateJob(job, { status: 'converting', stage: 'Menjalankan transkrip AI (Whisper)...', progress: 45 });
        resultData = await transcribeWithWhisper({
          mediaPath: wavPath,
          modelKey: whisperModel,
          language: transcriptLang,
          detectedLanguageIso: detectedLangIso,
          onStage: (patch) => {
            if (job.status !== 'cancelled') {
              this._updateJob(job, { status: 'converting', ...patch });
            }
          },
        });
      }

      if (job.status === 'cancelled') {
        this._cleanupTempFiles(tempPrefix);
        return;
      }

      const finalTitle = detectedTitle || (job.title !== 'Memproses transkrip...' ? job.title : 'Transkrip');
      const outputs = buildTranscriptOutputs(resultData.segments, {
        title: finalTitle,
        url: job.url,
        source: resultData.source,
        language: resultData.language,
      });

      const contentToWrite = outputs[fmt.ext] || outputs.txt;
      const baseClean = sanitizeFilename(`${finalTitle} - Transkrip`);
      const finalFilename = this._getUniqueFilename(baseClean, fmt.ext);
      const destPath = path.join(DOWNLOADS_DIR, finalFilename);
      fs.writeFileSync(destPath, contentToWrite, 'utf8');
      this._cleanupTempFiles(tempPrefix);

      const stat = fs.statSync(destPath);
      this._updateJob(job, {
        status: 'completed',
        stage: `Selesai (${resultData.source})`,
        progress: 100,
        title: finalTitle,
        filename: finalFilename,
        size: stat.size,
        transcript: {
          source: resultData.source,
          language: resultData.language,
          cleanText: outputs.cleanText,
          timestampedText: outputs.timestampedText,
          segmentsCount: resultData.segments.length,
        },
      });
    } catch (err) {
      this._cleanupTempFiles(tempPrefix);
      if (err.message === 'CANCELLED' || job.status === 'cancelled') {
        return;
      }
      this._updateJob(job, {
        status: 'error',
        stage: 'Transkrip gagal',
        error: humanizeError(err.message, job.platform),
      });
    }
  }

  _updateJob(job, patch) {
    Object.assign(job, patch);
    this.emit(`job:${job.id}`, { ...job });
  }

  async _runJob(job, options) {
    const { fmt, safeBitrate, safeResolution, embedThumbnail, startSec, endSec, cookiesBrowser, allowThumbRetry } = options;

    try {
      this._updateJob(job, { status: 'preparing', stage: 'Memeriksa engine konverter...', progress: 3 });
      const ytDlpPath = await ensureYtDlpBinary();
      if (job.status === 'cancelled') return;

      const tempPrefix = `temp_${job.id}`;
      const outputTemplate = path.join(DOWNLOADS_DIR, `${tempPrefix}.%(title).90s.%(ext)s`);

      const args = [
        ...getBaseYtDlpArgs({ url: job.url, cookiesBrowser }),
        '--newline',
        '--progress',
      ];

      if (fmt.kind === 'audio') {
        args.push('--extract-audio', '--audio-format', fmt.codec);
        if (fmt.lossy) {
          args.push('--audio-quality', `${safeBitrate}K`);
        } else {
          args.push('--audio-quality', '0');
        }
      } else {
        // Video format (MP4 / MKV / WEBM)
        if (safeResolution === 'best') {
          args.push('-f', 'bv*+ba/b');
        } else {
          args.push('-f', `bv*[height<=${safeResolution}]+ba/b[height<=${safeResolution}]/b`);
        }

        if (fmt.ext === 'mp4') {
          const sortExpr = safeResolution === 'best'
            ? 'vcodec:h264,acodec:aac,ext:mp4:m4a'
            : `res:${safeResolution},vcodec:h264,acodec:aac,ext:mp4:m4a`;
          args.push('-S', sortExpr);
        } else if (fmt.ext === 'webm') {
          const sortExpr = safeResolution === 'best' ? 'ext:webm' : `res:${safeResolution},ext:webm`;
          args.push('-S', sortExpr);
        } else if (safeResolution !== 'best') {
          args.push('-S', `res:${safeResolution}`);
        }

        args.push('--merge-output-format', fmt.ext);
      }

      if (embedThumbnail && fmt.embedThumb) {
        args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
      }
      args.push('--add-metadata');

      if (startSec !== null || endSec !== null) {
        const startStr = startSec !== null ? String(startSec) : '0';
        const endStr = endSec !== null ? String(endSec) : 'inf';
        args.push('--download-sections', `*${startStr}-${endStr}`);
        args.push('--force-keyframes-at-cuts');
      }

      args.push(
        '--print',
        'after_move:FINAL_PATH:%(filepath)s',
        '--print',
        'before_dl:MEDIA_TITLE:%(title)s',
        '-o',
        outputTemplate,
        job.url
      );

      this._updateJob(job, {
        status: 'downloading',
        stage: fmt.kind === 'video' ? 'Mengambil stream & mengunduh video...' : 'Mengambil stream & mengunduh audio...',
        progress: 8,
      });

      const proc = spawn(ytDlpPath, args, { windowsHide: true });
      this.processes.set(job.id, proc);

      let finalFilePath = null;
      let stderrLines = [];
      let stdoutBuffer = '';
      let streamPhase = 0;

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        if (trimmed.startsWith('MEDIA_TITLE:')) {
          const detectedTitle = trimmed.slice('MEDIA_TITLE:'.length).trim();
          if (detectedTitle) {
            this._updateJob(job, { title: detectedTitle.replace(/[\r\n]+/g, ' ').trim() });
          }
          return;
        }

        if (trimmed.startsWith('FINAL_PATH:')) {
          finalFilePath = trimmed.slice('FINAL_PATH:'.length).trim();
          return;
        }

        if (trimmed.startsWith('[download] Destination:')) {
          streamPhase += 1;
          return;
        }

        const dlMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?at\s+([^\s]+))?(?:.*?ETA\s+([^\s]+))?/);
        if (dlMatch) {
          const rawPct = parseFloat(dlMatch[1]);
          let mappedPct;
          let mediaWord = fmt.kind === 'video' ? 'video' : 'audio';

          if (fmt.kind === 'video') {
            if (streamPhase >= 2) {
              mediaWord = 'audio video';
              mappedPct = Math.round(62 + (rawPct * 0.22));
            } else {
              mappedPct = Math.round(10 + (rawPct * 0.52));
            }
          } else {
            mappedPct = Math.round(10 + (rawPct * 0.72));
          }

          const pct = Math.min(84, Math.max(job.progress || 10, mappedPct));
          this._updateJob(job, {
            status: 'downloading',
            stage: `Mengunduh ${mediaWord}... ${dlMatch[1]}%`,
            progress: pct,
            speed: dlMatch[2] || '',
            eta: dlMatch[3] || '',
          });
          return;
        }

        if (
          trimmed.includes('[ExtractAudio]') ||
          trimmed.includes('[Merger]') ||
          trimmed.includes('[VideoRemuxer]') ||
          trimmed.includes('[VideoConvertor]') ||
          trimmed.includes('[ThumbnailsConvertor]') ||
          trimmed.includes('[Metadata]') ||
          trimmed.includes('[EmbedThumbnail]')
        ) {
          const detailLabel = fmt.kind === 'audio'
            ? (fmt.lossy ? ` ${safeBitrate}kbps` : '')
            : (safeResolution === 'best' ? ' (Terbaik)' : ` ${safeResolution}p`);
          this._updateJob(job, {
            status: 'converting',
            stage: `Memproses ${fmt.label}${detailLabel}...`,
            progress: Math.max(job.progress || 90, 90),
            speed: '',
            eta: '',
          });
        }
      };

      proc.stdout.on('data', (chunk) => {
        stdoutBuffer += chunk.toString();
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || '';
        lines.forEach(handleLine);
      });

      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        text.split(/\r?\n/).forEach((l) => {
          const trimmed = l.trim();
          if (trimmed) {
            stderrLines.push(trimmed);
            handleLine(trimmed);
          }
        });
      });

      proc.on('error', (err) => {
        this.processes.delete(job.id);
        this._updateJob(job, {
          status: 'error',
          stage: 'Gagal menjalankan proses konversi.',
          error: err.message,
        });
      });

      proc.on('close', (code) => {
        this.processes.delete(job.id);
        if (stdoutBuffer) handleLine(stdoutBuffer);

        if (job.status === 'cancelled') {
          this._cleanupTempFiles(tempPrefix);
          return;
        }

        if (code !== 0) {
          const combinedErr = stderrLines.join('\n');
          const isThumbError = embedThumbnail && allowThumbRetry && /thumbnail|EmbedThumbnail|ThumbnailsConvertor/i.test(combinedErr);
          this._cleanupTempFiles(tempPrefix);

          if (isThumbError) {
            this._updateJob(job, { stage: 'Mengulang proses tanpa cover art...', progress: 15 });
            this._runJob(job, { ...options, embedThumbnail: false, allowThumbRetry: false });
            return;
          }

          const errLine = stderrLines.reverse().find((l) => l.startsWith('ERROR:')) || stderrLines[0] || 'Konversi gagal.';
          this._updateJob(job, {
            status: 'error',
            stage: 'Konversi gagal',
            error: humanizeError(errLine, job.platform),
          });
          return;
        }

        const resolvedPath = this._locateOutputFile(finalFilePath, tempPrefix, fmt.ext);
        if (!resolvedPath || !fs.existsSync(resolvedPath)) {
          this._updateJob(job, {
            status: 'error',
            stage: 'File hasil konversi tidak ditemukan.',
            error: 'Output file missing after conversion.',
          });
          return;
        }

        const defaultPlaceholder = fmt.kind === 'video' ? 'Memproses video...' : 'Memproses audio...';
        const baseClean = sanitizeFilename(
          job.title !== defaultPlaceholder
            ? job.title
            : path.basename(resolvedPath, path.extname(resolvedPath)).replace(`${tempPrefix}.`, '')
        );
        const finalFilename = this._getUniqueFilename(baseClean, fmt.ext);
        const destPath = path.join(DOWNLOADS_DIR, finalFilename);
        fs.renameSync(resolvedPath, destPath);
        this._cleanupTempFiles(tempPrefix);

        const stat = fs.statSync(destPath);
        this._updateJob(job, {
          status: 'completed',
          stage: 'Selesai! Siap didownload',
          progress: 100,
          speed: '',
          eta: '',
          filename: finalFilename,
          size: stat.size,
        });
      });
    } catch (err) {
      this._updateJob(job, {
        status: 'error',
        stage: 'Konversi gagal',
        error: humanizeError(err.message, job.platform),
      });
    }
  }

  _locateOutputFile(printedPath, tempPrefix, expectedExt) {
    if (printedPath && fs.existsSync(printedPath)) {
      return printedPath;
    }
    const files = fs.readdirSync(DOWNLOADS_DIR);
    const match = files.find((f) => f.startsWith(`${tempPrefix}.`) && f.endsWith(`.${expectedExt}`));
    if (match) return path.join(DOWNLOADS_DIR, match);
    const anyTemp = files.find((f) => f.startsWith(`${tempPrefix}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl'));
    return anyTemp ? path.join(DOWNLOADS_DIR, anyTemp) : null;
  }

  _getUniqueFilename(baseName, ext) {
    let candidate = `${baseName}.${ext}`;
    let counter = 1;
    while (fs.existsSync(path.join(DOWNLOADS_DIR, candidate))) {
      candidate = `${baseName} (${counter}).${ext}`;
      counter += 1;
    }
    return candidate;
  }

  _cleanupTempFiles(tempPrefix) {
    try {
      const files = fs.readdirSync(DOWNLOADS_DIR);
      for (const f of files) {
        if (f.startsWith(tempPrefix)) {
          fs.rmSync(path.join(DOWNLOADS_DIR, f), { force: true });
        }
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.status === 'completed' || job.status === 'error' || job.status === 'cancelled') {
      return false;
    }
    this._updateJob(job, {
      status: 'cancelled',
      stage: 'Dibatalkan oleh pengguna',
      speed: '',
      eta: '',
    });
    const proc = this.processes.get(jobId);
    if (proc) {
      proc.kill('SIGTERM');
      setTimeout(() => {
        if (!proc.killed) proc.kill('SIGKILL');
      }, 1500);
    }
    return true;
  }
}

module.exports = {
  ConversionManager,
  DOWNLOADS_DIR,
  SUPPORTED_FORMATS,
  ensureYtDlpBinary,
  hasCookiesFile,
  inspectUrl,
  saveCookiesContent,
};
