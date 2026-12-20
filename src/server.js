const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const QRCode = require('qrcode');
const {
  ConversionManager,
  DOWNLOADS_DIR,
  SUPPORTED_FORMATS,
  ensureYtDlpBinary,
  hasCookiesFile,
  inspectUrl,
  saveCookiesContent,
} = require('./converter');

function createApp(options = {}) {
  const app = express();
  app.set('trust proxy', 1);

  // Allow cross-origin access from Vercel frontend (https://ansconvert.vercel.app)
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });
  const manager = new ConversionManager();
  const isElectron = Boolean(options.isElectron);

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      isElectron,
      hasCookiesFile: hasCookiesFile(),
      downloadsDir: DOWNLOADS_DIR,
      formats: Object.entries(SUPPORTED_FORMATS).map(([key, info]) => ({
        id: key,
        kind: info.kind,
        label: info.label,
        lossy: info.lossy,
        embedThumb: info.embedThumb,
      })),
    });
  });

  app.post('/api/cookies', (req, res) => {
    try {
      const { content } = req.body || {};
      const saved = saveCookiesContent(content);
      res.json({ ok: true, hasCookiesFile: saved });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message || 'Gagal menyimpan cookies.' });
    }
  });

  app.post('/api/inspect', async (req, res) => {
    try {
      const { url, cookiesBrowser } = req.body || {};
      const info = await inspectUrl(url, { cookiesBrowser });
      res.json({ ok: true, info });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || 'Gagal memeriksa link.' });
    }
  });

  app.post('/api/convert', async (req, res) => {
    try {
      const {
        url,
        format,
        bitrate,
        resolution,
        embedThumbnail,
        startTime,
        endTime,
        cookiesBrowser,
        transcriptMethod,
        transcriptLang,
        whisperModel,
        titleHint,
      } = req.body || {};
      const job = await manager.startConversion({
        url,
        format,
        bitrate,
        resolution,
        embedThumbnail,
        startTime,
        endTime,
        cookiesBrowser,
        transcriptMethod,
        transcriptLang,
        whisperModel,
        titleHint,
      });
      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || 'Gagal memulai konversi.' });
    }
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = manager.getJob(req.params.id);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Job tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.get('/api/jobs/:id/events', (req, res) => {
    const job = manager.getJob(req.params.id);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Job tidak ditemukan.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (payload) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send(job);

    if (job.status === 'completed' || job.status === 'error' || job.status === 'cancelled') {
      res.end();
      return;
    }

    const listener = (updated) => {
      send(updated);
      if (updated.status === 'completed' || updated.status === 'error' || updated.status === 'cancelled') {
        manager.off(`job:${job.id}`, listener);
        res.end();
      }
    };

    manager.on(`job:${job.id}`, listener);

    req.on('close', () => {
      manager.off(`job:${job.id}`, listener);
    });
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    const cancelled = manager.cancelJob(req.params.id);
    res.json({ ok: cancelled });
  });

  app.get('/api/history', (_req, res) => {
    res.json({ ok: true, files: manager.listHistory() });
  });

  app.delete('/api/history/:filename', (req, res) => {
    const removed = manager.deleteFile(req.params.filename);
    if (!removed) {
      res.status(404).json({ ok: false, error: 'File tidak ditemukan.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/download/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(DOWNLOADS_DIR, safeName);
    if (!filePath.startsWith(DOWNLOADS_DIR) || !fs.existsSync(filePath)) {
      res.status(404).send('File tidak ditemukan.');
      return;
    }
    res.download(filePath, safeName);
  });

  app.get('/api/transcript/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(DOWNLOADS_DIR, safeName);
    if (!filePath.startsWith(DOWNLOADS_DIR) || !fs.existsSync(filePath)) {
      res.status(404).json({ ok: false, error: 'File transkrip tidak ditemukan.' });
      return;
    }
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ ok: true, filename: safeName, content });
  });

  app.get('/api/stream/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(DOWNLOADS_DIR, safeName);
    if (!filePath.startsWith(DOWNLOADS_DIR) || !fs.existsSync(filePath)) {
      res.status(404).send('File tidak ditemukan.');
      return;
    }

    const stat = fs.statSync(filePath);
    const ext = path.extname(safeName).slice(1).toLowerCase();
    const mimeTypes = {
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      wav: 'audio/wav',
      opus: 'audio/ogg',
      flac: 'audio/flac',
      mp4: 'video/mp4',
      mkv: 'video/x-matroska',
      webm: 'video/webm',
    };
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
      if (Number.isNaN(start) || start >= stat.size || end >= stat.size) {
        res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath).pipe(res);
  });

  app.post('/api/open-folder', (_req, res) => {
    try {
      if (process.platform === 'win32') {
        spawn('explorer.exe', [DOWNLOADS_DIR], { detached: true, stdio: 'ignore' }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [DOWNLOADS_DIR], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [DOWNLOADS_DIR], { detached: true, stdio: 'ignore' }).unref();
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/download-apk', (_req, res) => {
    const cloudApk = path.join(__dirname, '..', 'AnsConvert-Cloud.apk');
    const fallbackApk = path.join(__dirname, '..', 'AnsConvert.apk');
    const target = fs.existsSync(cloudApk) ? cloudApk : fallbackApk;
    if (!fs.existsSync(target)) {
      res.status(404).send('File APK belum tersedia.');
      return;
    }
    res.download(target, path.basename(target));
  });

  function getLanNetworkInfo(req) {
    const targetPort = isElectron
      ? (Number(process.env.PORT) || 3456)
      : (req.socket?.localPort || Number(process.env.PORT) || 3456);
    const ifaces = os.networkInterfaces();
    const candidates = [];

    for (const [name, entries] of Object.entries(ifaces)) {
      for (const info of entries || []) {
        if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
          candidates.push({ name, ip: info.address, url: `http://${info.address}:${targetPort}` });
        }
      }
    }

    candidates.sort((a, b) => {
      const score = (x) => (x.name.toLowerCase().includes('wi-fi') || x.name.toLowerCase().includes('wlan') ? 2 : 0)
        + (x.ip.startsWith('192.168.') ? 1 : 0);
      return score(b) - score(a);
    });

    const primary = candidates[0] || { name: 'localhost', ip: '127.0.0.1', url: `http://localhost:${targetPort}` };
    return { primary, candidates };
  }

  app.get('/api/ios-profile', (req, res) => {
    try {
      const hostHeader = req.get('host');
      const proto = req.protocol === 'https' ? 'https' : 'http';
      const targetUrl = hostHeader && !hostHeader.startsWith('localhost') && !hostHeader.startsWith('127.0.0.1')
        ? `${proto}://${hostHeader}`
        : getLanNetworkInfo(req).primary.url;

      const iconPath = path.join(__dirname, '..', 'public', 'logo-180.png');
      const fallbackIcon = path.join(__dirname, '..', 'public', 'logo.png');
      const chosenIcon = fs.existsSync(iconPath) ? iconPath : fallbackIcon;
      const iconBase64 = fs.existsSync(chosenIcon) ? fs.readFileSync(chosenIcon).toString('base64') : '';

      const escapeXml = (s) => String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

      const iconEntry = iconBase64
        ? `\n      <key>Icon</key>\n      <data>${iconBase64}</data>`
        : '';

      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>${iconEntry}
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>AnsConvert</string>
      <key>PayloadDescription</key>
      <string>Pintasan aplikasi AnsConvert untuk iPhone</string>
      <key>PayloadDisplayName</key>
      <string>AnsConvert WebClip</string>
      <key>PayloadIdentifier</key>
      <string>com.ansconvert.ios.webclip</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>6A4F9C2E-8B1A-4D7F-9E32-202612130001</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>Precomposed</key>
      <true/>
      <key>URL</key>
      <string>${escapeXml(targetUrl)}</string>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Instal ikon aplikasi AnsConvert ke Layar Utama iPhone Anda.</string>
  <key>PayloadDisplayName</key>
  <string>AnsConvert (iPhone)</string>
  <key>PayloadIdentifier</key>
  <string>com.ansconvert.ios.profile</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>6A4F9C2E-8B1A-4D7F-9E32-202612130000</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>`;

      res.setHeader('Content-Type', 'application/x-apple-aspen-config');
      res.setHeader('Content-Disposition', 'attachment; filename="AnsConvert-iPhone.mobileconfig"');
      res.send(plist);
    } catch (err) {
      res.status(500).send(`Gagal membuat profil iOS: ${err.message}`);
    }
  });

  app.get('/api/network-info', async (req, res) => {
    try {
      const hostHeader = req.get('host');
      const proto = req.protocol === 'https' ? 'https' : 'http';
      const isPublicHost = hostHeader && !hostHeader.startsWith('localhost') && !hostHeader.startsWith('127.0.0.1');

      const { primary, candidates } = getLanNetworkInfo(req);
      const qrTargetUrl = isPublicHost ? `${proto}://${hostHeader}` : primary.url;
      const qrDataUrl = await QRCode.toDataURL(qrTargetUrl, {
        width: 240,
        margin: 2,
        color: { dark: '#050d24', light: '#ffffff' },
      });

      res.json({
        ok: true,
        primaryUrl: qrTargetUrl,
        qrDataUrl,
        interfaces: candidates,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  return app;
}

function startServer({ port = 3456, host = '127.0.0.1', isElectron = false } = {}) {
  const app = createApp({ isElectron });
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      // Warm up yt-dlp binary check asynchronously
      ensureYtDlpBinary().catch(() => {});
      resolve({ server, port: actualPort, url: `http://${host}:${actualPort}` });
    });
    server.on('error', reject);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3456;
  const host = process.env.HOST || '0.0.0.0';
  startServer({ port, host, isElectron: false })
    .then(({ port: actualPort }) => {
      console.log(`AnsConvert Web Server berjalan di http://localhost:${actualPort}`);
    })
    .catch((err) => {
      console.error('Gagal menjalankan server:', err);
      process.exit(1);
    });
}

module.exports = { createApp, startServer };
