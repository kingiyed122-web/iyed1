const express = require('express');
const path = require('path');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

const ADMIN_KEY = process.env.ADMIN_KEY || 'void-owner-2026';
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'iyedxsonic1@gmail.com')
  .toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
function isOwnerEmail(email) {
  return ADMIN_EMAILS.includes(String(email || '').toLowerCase().trim());
}
const adminState = {
  maintenance: false,
  maintenanceMsg: 'التطبيق في صيانة سريعة الآن، سنعود بعد قليل.',
  allowImages: true,
  allowGuest: true,
  banner: '',
  extraRule: '',
  stats: { messages: 0, images: 0, startedAt: new Date().toISOString() },
  users: [],
  reports: []
};
function requireAdmin(req, res, next) {
  if (req.headers['x-admin-key'] !== ADMIN_KEY) {
    return res.status(401).json({ error: 'مفتاح المالك غير صحيح.' });
  }
  next();
}
app.get('/api/ping', (_, res) => res.json({ ok: true }));
app.get('/api/app-config', (_, res) => {
  res.json({
    maintenance: adminState.maintenance,
    maintenanceMsg: adminState.maintenanceMsg,
    allowImages: adminState.allowImages,
    allowGuest: adminState.allowGuest,
    banner: adminState.banner
  });
});
app.post('/api/track-login', (req, res) => {
  const { name, email, picture, provider } = req.body || {};
  const id = String(email || 'guest').toLowerCase().slice(0, 120);
  const now = new Date().toISOString();
  const existing = adminState.users.find(u => u.id === id);
  if (existing) {
    existing.name = String(name || existing.name).slice(0, 60);
    existing.picture = String(picture || existing.picture || '').slice(0, 300);
    existing.lastSeen = now;
    existing.logins += 1;
  } else {
    adminState.users.unshift({
      id,
      name: String(name || 'زائر').slice(0, 60),
      email: String(email || 'guest').slice(0, 120),
      picture: String(picture || '').slice(0, 300),
      provider: String(provider || 'guest').slice(0, 20),
      firstSeen: now,
      lastSeen: now,
      logins: 1
    });
    if (adminState.users.length > 200) adminState.users.length = 200;
  }
  const owner = isOwnerEmail(email);
  res.json({ ok: true, isOwner: owner, adminKey: owner ? ADMIN_KEY : undefined });
});
app.get('/api/admin/data', requireAdmin, (_, res) => {
  res.json({
    settings: {
      maintenance: adminState.maintenance,
      maintenanceMsg: adminState.maintenanceMsg,
      allowImages: adminState.allowImages,
      allowGuest: adminState.allowGuest,
      banner: adminState.banner,
      extraRule: adminState.extraRule
    },
    stats: adminState.stats,
    users: adminState.users,
    reports: adminState.reports
  });
});
app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const b = req.body || {};
  if (typeof b.maintenance === 'boolean') adminState.maintenance = b.maintenance;
  if (typeof b.maintenanceMsg === 'string') adminState.maintenanceMsg = b.maintenanceMsg.slice(0, 200);
  if (typeof b.allowImages === 'boolean') adminState.allowImages = b.allowImages;
  if (typeof b.allowGuest === 'boolean') adminState.allowGuest = b.allowGuest;
  if (typeof b.banner === 'string') adminState.banner = b.banner.slice(0, 220);
  if (typeof b.extraRule === 'string') adminState.extraRule = b.extraRule.slice(0, 600);
  res.json({ ok: true });
});
app.post('/api/admin/clear', requireAdmin, (req, res) => {
  const { target } = req.body || {};
  if (target === 'reports') adminState.reports = [];
  if (target === 'users') adminState.users = [];
  res.json({ ok: true });
});

app.get('/api/auth-config', (_, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' });
});

function decodeJwtPayload(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (_) {
    return null;
  }
}

app.post('/api/auth/google', async (req, res) => {
  const { credential } = req.body || {};
  if (!credential) return res.status(400).json({ error: 'رمز التحقق مفقود.' });
  try {
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, {
      signal: AbortSignal.timeout(8000)
    });
    const info = await r.json();
    if (!r.ok || !info.email) {
      return res.status(401).json({ error: 'تعذر التحقق من حساب Google.' });
    }
    if (process.env.GOOGLE_CLIENT_ID && info.aud !== process.env.GOOGLE_CLIENT_ID) {
      return res.status(401).json({ error: 'معرف العميل غير مطابق.' });
    }
    const owner = isOwnerEmail(info.email);
    return res.json({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      isOwner: owner,
      adminKey: owner ? ADMIN_KEY : undefined
    });
  } catch (e) {
    const payload = decodeJwtPayload(credential);
    if (payload && payload.email && (!process.env.GOOGLE_CLIENT_ID || payload.aud === process.env.GOOGLE_CLIENT_ID)) {
      const owner = isOwnerEmail(payload.email);
      return res.json({
        name: payload.name || payload.email.split('@')[0],
        email: payload.email,
        picture: payload.picture || '',
        isOwner: owner,
        adminKey: owner ? ADMIN_KEY : undefined
      });
    }
    return res.status(500).json({ error: 'خطأ في الاتصال بخادم Google.' });
  }
});

app.post('/api/auth/google-token', async (req, res) => {
  const { access_token } = req.body || {};
  if (!access_token) return res.status(400).json({ error: 'رمز الوصول مفقود.' });
  try {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { 'Authorization': `Bearer ${access_token}` },
      signal: AbortSignal.timeout(8000)
    });
    const info = await r.json();
    if (!r.ok || !info.email) return res.status(401).json({ error: 'تعذر جلب بيانات حساب Google.' });
    const owner = isOwnerEmail(info.email);
    return res.json({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      isOwner: owner,
      adminKey: owner ? ADMIN_KEY : undefined
    });
  } catch (e) {
    return res.status(500).json({ error: 'خطأ في الاتصال بخادم Google.' });
  }
});

app.get('/.well-known/assetlinks.json', (_, res) => {
  const pkg = process.env.TWA_PACKAGE_NAME || 'com.voidai.app';
  const sha = process.env.TWA_SHA256 || 'REPLACE_WITH_YOUR_APP_SHA256_FINGERPRINT';
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: pkg,
      sha256_cert_fingerprints: [sha]
    }
  }]);
});

app.get('/icon.svg', (_, res) => {
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#000000"/>
  <defs>
    <radialGradient id="aura" cx="50%" cy="50%" r="48%">
      <stop offset="55%" stop-color="#ef4444" stop-opacity="0.35"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="45%" stop-color="#f87171"/>
      <stop offset="100%" stop-color="#dc2626"/>
    </linearGradient>
  </defs>
  <circle cx="256" cy="256" r="210" fill="url(#aura)"/>
  <circle cx="256" cy="256" r="126" fill="none" stroke="url(#ring)" stroke-width="14"/>
  <circle cx="256" cy="256" r="144" fill="none" stroke="#ef4444" stroke-width="3" opacity="0.45"/>
  <circle cx="256" cy="256" r="114" fill="#000000"/>
</svg>`);
});

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeVoidPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2;
  const rRing = size * 0.27, halfW = size * 0.022;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx, dy = y - cy;
      const dRing = Math.abs(Math.sqrt(dx * dx + dy * dy) - rRing);
      let r = 0, g = 0, b = 0;
      if (dRing < halfW) {
        const t = 1 - dRing / halfW;
        r = Math.min(255, Math.round(255 * Math.pow(t, 0.5)));
        g = Math.min(255, Math.round(220 * Math.pow(t, 1.4)));
        b = Math.min(255, Math.round(220 * Math.pow(t, 1.6)));
      } else {
        const glow = Math.exp(-dRing / (size * 0.055));
        r = Math.min(255, Math.round(220 * glow));
        g = Math.min(255, Math.round(35 * glow));
        b = Math.min(255, Math.round(35 * glow));
      }
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
const ICON_512 = makeVoidPng(512);
const ICON_192 = makeVoidPng(192);
app.get('/icon-512.png', (_, res) => res.type('image/png').send(ICON_512));
app.get('/icon-192.png', (_, res) => res.type('image/png').send(ICON_192));

app.get('/manifest.json', (_, res) => {
  res.json({
    id: '/',
    name: 'VOID AI',
    short_name: 'VOID AI',
    description: 'مساعد ذكاء اصطناعي متقدم للتحليل، البرمجة، المخططات البيانية، وتوليد الصور.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#000000',
    theme_color: '#000000',
    lang: 'ar',
    dir: 'rtl',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  });
});

app.get('/sw.js', (_, res) => {
  res.type('application/javascript').send(`
const CACHE_NAME = 'void-ai-v1';
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || e.request.url.includes('/api/')) return;
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});
`);
});

app.get('/privacy', (_, res) => {
  res.type('text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>سياسة الخصوصية - VOID AI</title>
  <style>
    body { margin: 0; background: #000; color: #f3f4f6; font-family: system-ui, -apple-system, sans-serif; line-height: 1.8; padding: 24px 16px; }
    .box { max-width: 720px; margin: 0 auto; background: #131418; border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; padding: 24px; }
    h1 { font-size: 1.45rem; margin-top: 0; color: #60a5fa; }
    h2 { font-size: 1.08rem; margin-top: 20px; color: #e5e7eb; }
    p, li { font-size: 0.94rem; color: #d1d5db; }
    a { color: #60a5fa; text-decoration: none; }
    .back { display: inline-block; margin-top: 18px; padding: 8px 16px; background: #1e1f26; border-radius: 10px; color: #fff; }
  </style>
</head>
<body>
  <div class="box">
    <h1>سياسة الخصوصية لتطبيق VOID AI</h1>
    <p>نحن نحترم خصوصيتك ونلتزم بحماية بياناتك عند استخدام تطبيق وموقع <strong>VOID AI</strong>.</p>
    <h2>1. البيانات التي يتم معالجتها</h2>
    <ul>
      <li><strong>النصوص والملفات المرسلة:</strong> عند إرسال رسالة أو صورة أو ملف للتحليل، يتم إرسال المحتوى مؤقتاً إلى خوادم المعالجة بالذكاء الاصطناعي (Google Gemini API وCloudflare Workers AI) لتوليد الرد فقط.</li>
      <li><strong>بيانات تسجيل الدخول:</strong> عند تسجيل الدخول عبر Google أو الدخول كزائر، نستخدم الاسم والبريد الإلكتروني والصورة الرمزية فقط لعرض حسابك وحفظ محادثاتك محلياً على جهازك، ولا نبيع بياناتك لأي طرف ثالث.</li>
    </ul>
    <h2>2. أمان المحتوى والإبلاغ</h2>
    <p>يطبّق VOID AI فلاتر أمان لمنع توليد أي محتوى عنيف أو مسيء أو غير مناسب. كما يتوفر زر «إبلاغ» بجانب كل رد أو صورة للإبلاغ الفوري عن أي محتوى غير لائق.</p>
    <h2>3. التعديلات والتواصل</h2>
    <p>للاستفسارات المتعلقة بالخصوصية أو البلاغات، يمكنكم التواصل عبر صفحة المشروع على GitHub: <strong>kingiyed122-web/iyed1</strong>.</p>
    <a class="back" href="/">العودة إلى VOID AI</a>
  </div>
</body>
</html>`);
});

app.post('/api/report', (req, res) => {
  const { reason, details, snippet } = req.body || {};
  const entry = {
    time: new Date().toISOString(),
    reason: String(reason || 'unspecified').slice(0, 100),
    details: String(details || '').slice(0, 300),
    snippet: String(snippet || '').slice(0, 200)
  };
  adminState.reports.unshift(entry);
  if (adminState.reports.length > 100) adminState.reports.length = 100;
  console.log('[CONTENT REPORT]', entry);
  res.json({ ok: true, message: 'تم استلام البلاغ بنجاح.' });
});

function isUnsafePrompt(text) {
  if (!text) return false;
  const blocked = /(porn|nude|nsfw|sexually explicit|gore|beheading|suicide|self-harm|make a bomb|how to kill|اباحية|إباحي|عري|انتحار|إيذاء النفس|صنع قنبلة|قتل شخص)/i;
  return blocked.test(text);
}

async function fetchUrlText(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5000) });
    const html = await r.text();
    return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
  } catch (e) { return ''; }
}

async function fetchNewsRss(query) {
  try {
    const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=ar&gl=EG&ceid=EG:ar`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(4500)
    });
    const xml = await r.text();
    const items = [], re = /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/gi;
    let m;
    while ((m = re.exec(xml)) !== null && items.length < 5) {
      const t = m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
      const d = (m[2] || '').trim();
      if (t) items.push(d ? `${t} (${d})` : t);
    }
    return items.join('\n- ');
  } catch (_) {}
  return '';
}

async function fetchWebSearch(query) {
  const results = [];
  try {
    const [ddgRes, newsRes] = await Promise.all([
      fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(4500)
      }).then(r => r.text()).catch(() => ''),
      fetchNewsRss(query)
    ]);
    if (ddgRes) {
      const re = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
      let m, count = 0;
      while ((m = re.exec(ddgRes)) !== null && count < 4) {
        results.push(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
        count++;
      }
    }
    if (newsRes) results.push(newsRes);
  } catch (_) {}
  return results.join('\n- ');
}

async function generateCloudflareImage(prompt) {
  const acc = process.env.CF_ACCOUNT_ID;
  const tok = process.env.CF_API_TOKEN;
  if (!acc || !tok) return null;

  const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
  const safePrompt = `${cleanEng}, safe for work, clean, high quality, detailed`;
  const r = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tok}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prompt: safePrompt, steps: 4 }),
      signal: AbortSignal.timeout(55000)
    }
  );
  const ct = r.headers.get('content-type') || '';
  if (r.ok && ct.startsWith('image/')) {
    const buf = Buffer.from(await r.arrayBuffer());
    return `data:${ct};base64,${buf.toString('base64')}`;
  }
  const data = await r.json();
  if (r.ok && data?.result?.image) {
    return `data:image/jpeg;base64,${data.result.image}`;
  }
  throw new Error(data?.errors?.[0]?.message || 'تعذر توليد الصورة عبر Cloudflare.');
}

async function callCloudflareText(messages, sysText) {
  const acc = process.env.CF_ACCOUNT_ID;
  const tok = process.env.CF_API_TOKEN;
  if (!acc || !tok) return null;
  try {
    const cfMsgs = [{ role: 'system', content: sysText }].concat(
      messages.slice(-16).map(m => ({
        role: m.role === 'model' ? 'assistant' : 'user',
        content: m.text || '...'
      }))
    );
    const r = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${tok}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ messages: cfMsgs, max_tokens: 1800 }),
        signal: AbortSignal.timeout(25000)
      }
    );
    const data = await r.json();
    const reply = data?.result?.response;
    if (r.ok && reply) return { text: reply };
  } catch (_) {}
  return null;
}

async function callGemini(key, contents, sysText, mode, rawMessages) {
  const models = (mode === 'deep' || mode === 'multi')
    ? ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
    : ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'];

  const safetySettings = [
    { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
    { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
    { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
    { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' }
  ];

  let lastErr = 'الخادم مزدحم مؤقتاً، حاول مجدداً.';
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({
              contents,
              systemInstruction: { parts: [{ text: sysText }] },
              safetySettings,
              generationConfig: { temperature: mode === 'creative' ? 0.9 : 0.7 }
            }),
            signal: AbortSignal.timeout(20000)
          }
        );
        const data = await response.json();
        if (data?.candidates?.[0]?.finishReason === 'SAFETY') {
          return { text: 'عذراً، لا يمكنني تلبية هذا الطلب التزاماً بسياسات الأمان.' };
        }
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (response.ok && text) return { text };
        lastErr = data?.error?.message || lastErr;
        if (response.status === 503 || response.status === 429) {
          await new Promise(r => setTimeout(r, 500));
          continue;
        }
        break;
      } catch (e) { lastErr = e.message; }
    }
  }

  if (rawMessages) {
    const cfFallback = await callCloudflareText(rawMessages, sysText);
    if (cfFallback && cfFallback.text) return cfFallback;
  }

  return { error: lastErr };
}

app.post('/api/chat', async (req, res) => {
  if (adminState.maintenance) {
    return res.status(503).json({ error: adminState.maintenanceMsg || 'التطبيق في وضع الصيانة مؤقتاً.' });
  }
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });

  const { messages, system, mode } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const lastUser = messages[messages.length - 1];
  if (lastUser && isUnsafePrompt(lastUser.text)) {
    return res.json({ text: 'عذراً، هذا الطلب يخالف سياسات الأمان ولا يمكن تنفيذه.' });
  }

  if (lastUser && /^(اصنع|انش[ئء]|توليد|اعمل)\s*فيديو/i.test((lastUser.text || '').trim())) {
    return res.json({ text: 'ميزة توليد الفيديو معطلة مؤقتاً في الإصدار الأول (v1.0) لضمان أعلى استقرار وسرعة. يمكنك استخدام توليد الصور، المخططات البيانية، أو فحص الأكواد.' });
  }

  let extraContext = '';
  if (lastUser && lastUser.text) {
    const q = lastUser.text.trim();
    const urlMatch = q.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const pageText = await fetchUrlText(urlMatch[0]);
      if (pageText) extraContext += `\n\n[محتوى الصفحة]:\n${pageText}`;
    } else {
      const prevUser = messages.slice(0, -1).reverse().find(m => m.role === 'user' && m.text);
      const searchQ = (q.length < 40 && prevUser) ? `${prevUser.text} ${q}` : q;
      const isGreetingOrDraw = /^(مرحبا|اهلا|أهلا|سلام|هلا|شكرا|شكراً|كيف حالك|ارسم|رسم |انش[ئء]\s*صور|صورة\s|اصنع\s*صور|صمم\s*صور|تخيل\s*صور)/i.test(q);
      const needsLive = !isGreetingOrDraw && searchQ.length >= 4 && !q.includes('\x60\x60\x60');
      if (needsLive) {
        const searchRes = await fetchWebSearch(searchQ.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim());
        if (searchRes) extraContext += `\n\n[معلومات محدثة من الويب والأخبار بتاريخ اليوم]:\n- ${searchRes}`;
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const baseRules = `\nالتاريخ الحالي لليوم هو: ${today}.
أسلوب الرد:
- تذكّر سياق المحادثة السابقة بالكامل واربط كل رسالة جديدة بما قبلها دون أن تنسى الموضوع.
- ادخل في الإجابة مباشرة ولا تكرر أبداً عبارات الترحيب أو التعريف بالنفس مثل "أنا VOID AI" أو "أهلاً بك مجدداً".
- اعتمد دائماً على التاريخ الحالي (${today}) وعلى [معلومات محدثة من الويب والأخبار] عند توفرها، ولا تذكر مباريات أو أخباراً قديمة من 2024 على أنها حديثة.
- لديك معرفة واسعة بجميع الشخصيات العالمية، اللاعبين، الأندية، الدول، التاريخ، التكنولوجيا، والبرمجة.
- نظّم الإجابات الطويلة بعناوين قصيرة ونقاط مرتبة (استخدم **العنوان** والنقاط - ) مع أمثلة عملية.
- التزم دائماً بسياسات الأمان: ارفض أي محتوى عنيف أو جنسي أو ضار أو غير قانوني.
- إذا طلب المستخدم رسم أو إنشاء أو تصميم صورة جديدة بأي لغة (مثل العربية)، ترجم الفكرة فوراً إلى وصف إنجليزي بصري دقيق (بدون أي حروف عربية إطلاقاً) ورد فقط في سطر واحد:
GENERATE_IMAGE: <pure English visual prompt only, zero Arabic characters>
- إذا طلب المستخدم مخططاً بيانياً أو تحليل أرقام/ميزانية، اشرح باختصار ثم أضف في آخر سطر:
CHART_JSON: {"type":"bar","labels":["ع1","ع2","ع3"],"label":"القيمة","data":[10,20,30]}`;

  const defaultSys = 'أنت VOID AI، مساعد ذكاء اصطناعي متقدم وعملي تساعد في الإجابة عن جميع الأسئلة العامة، الشخصيات والأندية، الأخبار الحديثة، تحليل المشاريع، مراجعة الأكواد، البيانات، وتحليل الصور والملفات بدقة واحترافية.';
  const ownerRule = adminState.extraRule ? ('\nتعليمات المالك الإضافية: ' + adminState.extraRule) : '';
  const sysText = (system ? (defaultSys + '\n' + system) : defaultSys) + baseRules + ownerRule;

  const recent = messages.slice(-20);
  const contents = [];
  recent.forEach((m, idx) => {
    const parts = [];
    const txt = (m.text || '') + (idx === recent.length - 1 ? extraContext : '');
    if (txt.trim()) parts.push({ text: txt });
    if (m.imageBase64 && m.imageMime) parts.push({ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } });
    const role = m.role === 'model' ? 'model' : 'user';
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts = last.parts.concat(parts);
    } else {
      contents.push({ role, parts: parts.length ? parts : [{ text: '...' }] });
    }
  });

  const enrichedMsgs = recent.map((m, i) => i === recent.length - 1 ? { ...m, text: (m.text || '') + extraContext } : m);
  const out = await callGemini(key, contents, sysText, mode, enrichedMsgs);
  if (out.error) return res.status(500).json({ error: out.error });

  const reply = out.text.trim();
  const userText = (lastUser.text || '').trim();
  const isImgCmd = /^GENERATE(?:_IMAGE)?\b/i.test(reply) || /^(ارسم|رسم |انش[ئء]\s*صور|صورة\s|اصنع\s*صور|صمم\s*صور|تخيل\s*صور)/i.test(userText);
  if (isImgCmd) {
    if (!adminState.allowImages) {
      return res.json({ text: 'ميزة توليد الصور متوقفة مؤقتاً من قِبل المالك.' });
    }
    adminState.stats.images += 1;
    let engPrompt = reply.replace(/^GENERATE(?:_IMAGE)?\s*[:\-]?\s*/i, '').trim();
    const hasArabic = /[\u0600-\u06FF]/.test(engPrompt);
    if (engPrompt.length < 8 || hasArabic) {
      const tr = await callGemini(
        key,
        [{ role: 'user', parts: [{ text: `Translate and expand this image request into a vivid, safe, pure English image generation prompt (1-2 sentences, NO Arabic text, describe visual details clearly): ${userText}` }] }],
        'Output ONLY the pure English image prompt. Never include Arabic characters.',
        'daily'
      );
      if (tr.text && !/[\u0600-\u06FF]/.test(tr.text)) {
        engPrompt = tr.text.trim();
      } else {
        engPrompt = engPrompt.replace(/[\u0600-\u06FF]+/g, '').trim() || 'cinematic detailed digital illustration, high quality';
      }
    }
    if (isUnsafePrompt(engPrompt)) {
      return res.json({ text: 'عذراً، لا يمكن توليد هذه الصورة التزاماً بسياسات الأمان.' });
    }
    try {
      const cfUrl = await generateCloudflareImage(engPrompt);
      if (cfUrl) return res.json({ text: 'إليك الصورة:', imageUrl: cfUrl });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    return res.json({ text: 'إليك الصورة:', imagePrompt: engPrompt });
  }
  adminState.stats.messages += 1;
  res.json({ text: reply });
});

app.get('/admin', (_, res) => {
  res.type('text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>VOID AI — لوحة المالك</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
    body { background: #000; color: #f5f5f7; min-height: 100dvh; padding: 16px; }
    .wrap { max-width: 720px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
    .card { background: #0b090b; border: 1px solid rgba(239,68,68,0.25); border-radius: 18px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    h1 { font-size: 1.35rem; font-weight: 900; color: #fff; display: flex; justify-content: space-between; align-items: center; }
    h2 { font-size: 1rem; color: #f87171; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .stat { background: #130f12; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 12px; text-align: center; }
    .stat b { font-size: 1.3rem; display: block; color: #fff; }
    .stat span { font-size: 0.74rem; color: #9ca3af; }
    input, textarea { width: 100%; background: #000; border: 1px solid rgba(255,255,255,0.14); color: #fff; border-radius: 12px; padding: 10px 12px; font-size: 0.88rem; outline: none; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 0.88rem; }
    .btn { background: #dc2626; color: #fff; border: none; border-radius: 12px; padding: 11px 14px; font-weight: 700; font-size: 0.88rem; cursor: pointer; }
    .btn.sec { background: #1e1f26; border: 1px solid rgba(255,255,255,0.12); }
    .u-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: #130f12; border-radius: 12px; font-size: 0.82rem; }
    .u-av { width: 32px; height: 32px; border-radius: 50%; background: #dc2626; color: #fff; display: flex; align-items: center; justify-content: center; font-weight: 800; overflow: hidden; flex-shrink: 0; }
    .u-av img { width: 100%; height: 100%; object-fit: cover; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1><span>VOID AI — لوحة المالك</span><a href="/" style="color:#f87171;font-size:0.82rem;text-decoration:none;">العودة للتطبيق</a></h1>
    <div class="card" id="loginBox">
      <h2>تسجيل دخول المالك</h2>
      <input type="password" id="keyInput" placeholder="أدخل رمز المالك (ADMIN_KEY)..." />
      <button class="btn" id="loginBtn">دخول للوحة التحكم</button>
      <div id="err" style="color:#fca5a5;font-size:0.82rem;"></div>
    </div>
    <div id="panel" class="hidden" style="display:flex;flex-direction:column;gap:14px;">
      <div class="grid">
        <div class="stat"><b id="stMsgs">0</b><span>الرسائل</span></div>
        <div class="stat"><b id="stImgs">0</b><span>الصور</span></div>
        <div class="stat"><b id="stUsers">0</b><span>المسجلون</span></div>
      </div>
      <div class="card">
        <h2>التحكم المباشر بالتطبيق</h2>
        <label class="row"><span>وضع الصيانة (إيقاف مؤقت)</span><input type="checkbox" id="cMaint" style="width:auto;" /></label>
        <input id="cMaintMsg" placeholder="رسالة الصيانة للمستخدمين..." />
        <label class="row"><span>تفعيل توليد الصور</span><input type="checkbox" id="cImgs" style="width:auto;" /></label>
        <label class="row"><span>السماح بالدخول كزائر</span><input type="checkbox" id="cGuest" style="width:auto;" /></label>
        <input id="cBanner" placeholder="إشعار عام يظهر في أعلى التطبيق للجميع (اتركه فارغاً للإخفاء)..." />
        <textarea id="cRule" rows="2" placeholder="تعليمات إضافية للذكاء الاصطناعي تُطبّق فوراً على الجميع..."></textarea>
        <button class="btn" id="saveBtn">حفظ وتطبيق التغييرات فوراً</button>
        <div id="saveMsg" style="color:#34d399;font-size:0.82rem;"></div>
      </div>
      <div class="card">
        <div class="row"><h2>المستخدمون المسجلون</h2><button class="btn sec" id="clrUsers" style="padding:6px 10px;font-size:0.76rem;">مسح السجل</button></div>
        <div id="usersBox" style="display:flex;flex-direction:column;gap:6px;"></div>
      </div>
      <div class="card">
        <div class="row"><h2>البلاغات المستلمة</h2><button class="btn sec" id="clrReps" style="padding:6px 10px;font-size:0.76rem;">مسح البلاغات</button></div>
        <div id="repsBox" style="display:flex;flex-direction:column;gap:6px;"></div>
      </div>
    </div>
  </div>
  <script>
    var key = localStorage.getItem('void_admin_key') || '';
    async function load() {
      var r = await fetch('/api/admin/data', { headers: { 'x-admin-key': key } });
      if (!r.ok) return false;
      var d = await r.json();
      document.getElementById('loginBox').classList.add('hidden');
      document.getElementById('panel').classList.remove('hidden');
      document.getElementById('stMsgs').textContent = d.stats.messages;
      document.getElementById('stImgs').textContent = d.stats.images;
      document.getElementById('stUsers').textContent = d.users.length;
      document.getElementById('cMaint').checked = !!d.settings.maintenance;
      document.getElementById('cMaintMsg').value = d.settings.maintenanceMsg || '';
      document.getElementById('cImgs').checked = !!d.settings.allowImages;
      document.getElementById('cGuest').checked = !!d.settings.allowGuest;
      document.getElementById('cBanner').value = d.settings.banner || '';
      document.getElementById('cRule').value = d.settings.extraRule || '';
      document.getElementById('usersBox').innerHTML = d.users.length ? d.users.map(function (u) {
        return '<div class="u-row"><div class="u-av">' + (u.picture ? '<img src="' + u.picture + '"/>' : u.name.charAt(0)) + '</div><div style="flex:1;overflow:hidden;"><div style="font-weight:700;">' + u.name + ' (' + u.provider + ')</div><div style="color:#9ca3af;font-size:0.76rem;">' + u.email + ' • دخول: ' + u.logins + '</div></div></div>';
      }).join('') : '<div style="color:#9ca3af;font-size:0.82rem;">لا يوجد مسجلون بعد.</div>';
      document.getElementById('repsBox').innerHTML = d.reports.length ? d.reports.map(function (rp) {
        return '<div class="u-row" style="flex-direction:column;align-items:flex-start;"><b>' + rp.reason + '</b><span style="color:#9ca3af;">' + (rp.details || rp.snippet || '') + '</span></div>';
      }).join('') : '<div style="color:#9ca3af;font-size:0.82rem;">لا توجد بلاغات.</div>';
      return true;
    }
    document.getElementById('loginBtn').onclick = async function () {
      key = document.getElementById('keyInput').value.trim();
      if (await load()) localStorage.setItem('void_admin_key', key);
      else document.getElementById('err').textContent = 'الرمز غير صحيح.';
    };
    document.getElementById('saveBtn').onclick = async function () {
      await fetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': key },
        body: JSON.stringify({
          maintenance: document.getElementById('cMaint').checked,
          maintenanceMsg: document.getElementById('cMaintMsg').value,
          allowImages: document.getElementById('cImgs').checked,
          allowGuest: document.getElementById('cGuest').checked,
          banner: document.getElementById('cBanner').value,
          extraRule: document.getElementById('cRule').value
        })
      });
      document.getElementById('saveMsg').textContent = 'تم الحفظ وتطبيق الإعدادات!';
      setTimeout(function () { document.getElementById('saveMsg').textContent = ''; }, 2500);
    };
    document.getElementById('clrUsers').onclick = async function () {
      await fetch('/api/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ target: 'users' }) });
      load();
    };
    document.getElementById('clrReps').onclick = async function () {
      await fetch('/api/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ target: 'reports' }) });
      load();
    };
    (async function autoUnlock() {
      if (key && await load()) return;
      try {
        var u = JSON.parse(localStorage.getItem('nexus_user_v1') || 'null');
        if (u && u.email) {
          var tr = await fetch('/api/track-login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(u)
          });
          var td = await tr.json();
          if (td && td.isOwner && td.adminKey) {
            key = td.adminKey;
            localStorage.setItem('void_admin_key', key);
            await load();
          }
        }
      } catch (_) {}
    })();
  </script>
</body>
</html>`);
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`VOID AI running on port ${PORT}`));
