```javascript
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
  <rect width="512" height="512" rx="112" fill="#030407"/>
  <defs>
    <radialGradient id="spAura" cx="50%" cy="50%" r="50%">
      <stop offset="30%" stop-color="#38bdf8" stop-opacity="0.34"/>
      <stop offset="68%" stop-color="#6366f1" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#030407" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="spChrome" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="38%" stop-color="#38bdf8"/>
      <stop offset="72%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#e2e8f0"/>
    </linearGradient>
    <linearGradient id="spRing2" x1="100%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#e2e8f0" stop-opacity="0.95"/>
      <stop offset="50%" stop-color="#64748b" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.9"/>
    </linearGradient>
  </defs>
  <rect x="24" y="24" width="464" height="464" rx="98" fill="#07090e" stroke="rgba(255,255,255,0.12)" stroke-width="3"/>
  <circle cx="256" cy="256" r="205" fill="url(#spAura)"/>
  <ellipse cx="256" cy="256" rx="146" ry="104" transform="rotate(-22 256 256)" fill="none" stroke="url(#spChrome)" stroke-width="26"/>
  <ellipse cx="256" cy="256" rx="146" ry="104" transform="rotate(38 256 256)" fill="none" stroke="url(#spRing2)" stroke-width="20"/>
  <circle cx="256" cy="256" r="88" fill="#030407" stroke="url(#spChrome)" stroke-width="4" stroke-opacity="0.75"/>
  <circle cx="256" cy="256" r="14" fill="#e2e8f0"/>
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
        r = Math.min(255, Math.round(110 * glow));
        g = Math.min(255, Math.round(175 * glow));
        b = Math.min(255, Math.round(225 * glow));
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
    name: 'APEX AI',
    short_name: 'APEX AI',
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
  <title>سياسة الخصوصية - APEX AI</title>
  <style>
    body { margin: 0; background: #000; color: #f3f4f6; font-family: system-ui, -apple-system, sans-serif; line-height: 1.85; padding: 24px 16px; }
    .box { max-width: 780px; margin: 0 auto; background: #0d0c0f; border: 1px solid rgba(239,68,68,0.22); border-radius: 20px; padding: 26px; box-shadow: 0 20px 60px rgba(0,0,0,0.8); }
    h1 { font-size: 1.5rem; margin-top: 0; color: #f87171; }
    h2 { font-size: 1.08rem; margin-top: 22px; color: #ffffff; border-right: 3px solid #dc2626; padding-right: 10px; }
    p, li { font-size: 0.93rem; color: #d1d5db; }
    ul { padding-right: 20px; }
    li { margin-bottom: 6px; }
    a { color: #f87171; text-decoration: none; }
    .meta { font-size: 0.8rem; color: #9ca3af; margin-bottom: 14px; }
    .back { display: inline-block; margin-top: 20px; padding: 10px 18px; background: #dc2626; border-radius: 12px; color: #fff; font-weight: 700; }
  </style>
</head>
<body>
  <div class="box">
    <h1>سياسة الخصوصية لتطبيق APEX AI</h1>
    <div class="meta">آخر تحديث: ديسمبر 2026 • المالك والمطوّر: APEX AI (kingiyed122-web/iyed1)</div>
    <p>نحن نحترم خصوصيتك ونلتزم بحماية بياناتك الشخصية عند استخدام تطبيق الويب أو تطبيق الأندرويد (APK) الخاص بـ <strong>APEX AI</strong>. توضح هذه السياسة كيفية جمع البيانات واستخدامها وحمايتها.</p>

    <h2>1. تسجيل الدخول عبر Google واختيار الحسابات</h2>
    <ul>
      <li>عند الضغط على زر <strong>Continue with Google</strong>، يتم توجيهك إلى صفحة المصادقة الرسمية من Google لعرض حسابات Google المسجلة على جهازك حتى تختار الحساب الذي ترغب في الدخول به.</li>
      <li>نطلب فقط الصلاحيات الأساسية للقراءة (<code>openid</code>، <code>email</code>، <code>profile</code>) للحصول على <strong>الاسم، البريد الإلكتروني، والصورة الرمزية</strong> فقط.</li>
      <li>لا يطلب التطبيق ولا يمكنه الوصول إلى كلمة مرورك، رسائل Gmail، ملفات Google Drive، جهات الاتصال، أو أي بيانات حساسة أخرى في حسابك.</li>
      <li>يمكنك أيضاً استخدام التطبيق عبر وضع <strong>الزائر (Guest)</strong> دون ربط أي حساب.</li>
    </ul>

    <h2>2. البيانات التي يتم معالجتها أثناء المحادثة</h2>
    <ul>
      <li><strong>النصوص، الصور، والملفات المرفقة:</strong> عند إرسال رسالة أو صورة أو ملف للتحليل، يتم تمرير المحتوى مؤقتاً عبر الخادم إلى مزوّدي الذكاء الاصطناعي (Google Gemini API وCloudflare Workers AI) لتوليد الإجابة فقط.</li>
      <li><strong>البحث الحي في الويب:</strong> عند طرح أسئلة تتطلب معلومات حديثة، قد يتم إرسال استعلام البحث فقط إلى محركات بحث عامة (مثل DuckDuckGo وGoogle News RSS) لجلب أحدث النتائج دون إرسال هويتك الشخصية.</li>
      <li><strong>التخزين المحلي على جهازك:</strong> يتم حفظ سجل محادثاتك، دفاتر الملاحظات، التخصيص، الذاكرة المخصّصة، والمفضلة محلياً في ذاكرة متصفحك/تطبيقك (<code>localStorage</code>) معزولة لكل حساب.</li>
    </ul>

    <h2>3. سجل الدخول والأمان الإداري</h2>
    <ul>
      <li>يحتفظ الخادم مؤقتاً في الذاكرة بسجل مبسّط لعمليات تسجيل الدخول (الاسم، البريد، وقت الدخول، وعدد مرات الدخول) لأغراض الأمان ومراقبة استقرار الخدمة ومنع إساءة الاستخدام.</li>
      <li>لا نبيع أو نؤجر أو نشارك بيانات المستخدمين مع أي جهات إعلانية أو أطراف ثالثة لأغراض تجارية.</li>
    </ul>

    <h2>4. أمان المحتوى والإبلاغ</h2>
    <p>يطبّق APEX AI فلاتر أمان صارمة لمنع توليد أو معالجة أي محتوى عنيف، إباحي، ضار، أو غير قانوني. كما يتوفر زر <strong>«إبلاغ»</strong> بجانب كل رد لإرسال بلاغ فوري لمراجعة المحتوى غير اللائق.</p>

    <h2>5. الأذونات على جهاز الأندرويد (APK)</h2>
    <ul>
      <li><strong>الوصول إلى الإنترنت:</strong> ضروري للتواصل مع خوادم الذكاء الاصطناعي والبحث الحي.</li>
      <li><strong>الميكروفون والملفات (اختياري):</strong> يُستخدم فقط عند ضغطك على زر التسجيل الصوتي أو إرفاق صورة/ملف للتحليل.</li>
    </ul>

    <h2>6. حقوق المستخدم وحذف البيانات</h2>
    <p>يمكنك في أي وقت مسح محادثاتك وذاكرتك المخصّصة من داخل التطبيق، أو تسجيل الخروج لإزالة بيانات جلستك من الجهاز. كما يمكنك طلب حذف أي سجل مرتبط بحسابك عبر التواصل معنا.</p>

    <h2>7. خصوصية الأطفال والتواصل</h2>
    <p>التطبيق غير موجّه للأطفال دون سن 13 عاماً. لأي استفسارات أو طلبات متعلقة بالخصوصية، تواصل معنا عبر البريد الإلكتروني: <strong>iyedxsonic1@gmail.com</strong> أو عبر GitHub: <strong>kingiyed122-web/iyed1</strong>.</p>

    <a class="back" href="/">العودة إلى APEX AI</a>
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

async function generateHuggingFaceImage(prompt) {
  const hf = process.env.HF_TOKEN;
  if (!hf) return null;
  try {
    const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
    const safePrompt = `${cleanEng}, ultra detailed, sharp focus, natural lighting, photorealistic`;
    const r = await fetch('https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${hf}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ inputs: safePrompt }),
      signal: AbortSignal.timeout(30000)
    });
    const ct = r.headers.get('content-type') || '';
    if (r.ok && ct.startsWith('image/')) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 5000) return `data:${ct};base64,${buf.toString('base64')}`;
    }
  } catch (_) {}
  return null;
}

async function generatePollinationsImage(prompt) {
  try {
    const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
    const safePrompt = `${cleanEng}, ultra detailed, sharp focus, natural lighting, photorealistic`;
    const seed = Math.floor(Math.random() * 1000000);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(safePrompt)}?model=flux&width=1024&height=1024&nologo=true&seed=${seed}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    const ct = r.headers.get('content-type') || '';
    if (r.ok && ct.startsWith('image/')) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 5000) return `data:${ct};base64,${buf.toString('base64')}`;
    }
  } catch (_) {}
  return null;
}

async function generateAiHordeImage(prompt) {
  try {
    const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
    const safePrompt = `${cleanEng}, ultra detailed, sharp focus, natural lighting, photorealistic ### blurry, low quality, deformed, watermark`;
    const headers = {
      'Content-Type': 'application/json',
      'apikey': '0000000000',
      'Client-Agent': 'VOIDAI:1.0:voidai'
    };
    const startRes = await fetch('https://aihorde.net/api/v2/generate/async', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt: safePrompt,
        params: { width: 512, height: 512, steps: 25, n: 1, karras: true, sampler_name: 'k_euler' },
        nsfw: false,
        censor_nsfw: true,
        r2: true
      }),
      signal: AbortSignal.timeout(10000)
    });
    const startData = await startRes.json();
    if (!startRes.ok || !startData.id) return null;
    for (let i = 0; i < 16; i++) {
      await new Promise(r => setTimeout(r, 2500));
      const chkRes = await fetch(`https://aihorde.net/api/v2/generate/check/${startData.id}`, {
        headers: { 'Client-Agent': 'VOIDAI:1.0:voidai' },
        signal: AbortSignal.timeout(6000)
      });
      const chk = await chkRes.json();
      if (chk.faulted || chk.is_possible === false) return null;
      if (chk.done) {
        const stRes = await fetch(`https://aihorde.net/api/v2/generate/status/${startData.id}`, {
          headers: { 'Client-Agent': 'VOIDAI:1.0:voidai' },
          signal: AbortSignal.timeout(8000)
        });
        const st = await stRes.json();
        const img = st?.generations?.[0]?.img;
        if (!img) return null;
        if (img.startsWith('http')) {
          const imgR = await fetch(img, { signal: AbortSignal.timeout(10000) });
          if (imgR.ok) {
            const ct = imgR.headers.get('content-type') || 'image/webp';
            const buf = Buffer.from(await imgR.arrayBuffer());
            return `data:${ct};base64,${buf.toString('base64')}`;
          }
          return img;
        }
        return `data:image/webp;base64,${img}`;
      }
    }
  } catch (_) {}
  return null;
}

async function generateFreeServerImage(prompt) {
  try {
    const cf = await generateCloudflareImage(prompt);
    if (cf) return cf;
  } catch (_) {}
  const hf = await generateHuggingFaceImage(prompt);
  if (hf) return hf;
  const pol = await generatePollinationsImage(prompt);
  if (pol) return pol;
  const horde = await generateAiHordeImage(prompt);
  if (horde) return horde;
  return null;
}

async function generateCloudflareImage(prompt) {
  const acc = process.env.CF_ACCOUNT_ID;
  const tok = process.env.CF_API_TOKEN;
  if (!acc || !tok) return null;

  const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
  const safePrompt = `${cleanEng}, ultra detailed, sharp focus, natural lighting, high resolution, photorealistic, masterpiece, safe for work`;
  const r = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tok}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prompt: safePrompt, steps: 8 }),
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
              generationConfig: { temperature: mode === 'creative' ? 0.9 : 0.7, maxOutputTokens: 4096 }
            }),
            signal: AbortSignal.timeout(30000)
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


function buildContextContents(messages, extraContext) {
  const older = messages.length > 16 ? messages.slice(0, -16) : [];
  let olderSummary = '';
  if (older.length) {
    olderSummary = '\n[ملخص الرسائل الأقدم في هذه المحادثة]:\n' + older.slice(-12).map(m => {
      const who = m.role === 'model' ? 'VOID' : 'المستخدم';
      return `- ${who}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 140)}`;
    }).join('\n');
  }
  const cleanMsgs = messages.filter(m => !m.text || !/^(خطأ:|تعذر إتمام الطلب)/.test(m.text.trim()));
  const recent = (cleanMsgs.length ? cleanMsgs : messages).slice(-16);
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
  if (contents.length && contents[0].role === 'model') contents.shift();
  return { contents, recent, olderSummary };
}

async function buildImagePromptWithContext(key, messages, userText) {
  const ctxLines = messages.slice(-8).map(m => {
    const who = m.role === 'model' ? 'Assistant' : 'User';
    const extra = m.imagePrompt ? ` [Previous Image Prompt: ${m.imagePrompt}]` : '';
    return `${who}: ${(m.text || '').slice(0, 220)}${extra}`;
  }).join('\n');
  const tr = await callGemini(
    key,
    [{
      role: 'user',
      parts: [{
        text: `Conversation history:\n${ctxLines}\n\nLatest user request: "${userText}"\n\nTask: Write ONE vivid, ultra-detailed, pure English image generation prompt (2-3 sentences, NO Arabic characters).\nRules:\n- Keep the subject/context from previous messages if the user is modifying, correcting, or referring to it (e.g. "make it realistic", "put glasses on it", "change background").\n- Ignore complaints like "I told you not X" and focus strictly on what the final image MUST show.\n- Include realistic lighting, textures, camera framing, and high-detail visual descriptors.`
      }]
    }],
    'Output ONLY the pure English image prompt. Never include Arabic characters or explanations.',
    'daily'
  );
  if (tr.text && !/[\u0600-\u06FF]/.test(tr.text)) {
    return tr.text.trim();
  }
  return 'photorealistic ultra-detailed scene, natural lighting, sharp focus, 8k resolution';
}

app.post('/api/chat-stream', async (req, res) => {
  if (adminState.maintenance) {
    return res.status(503).json({ error: adminState.maintenanceMsg || 'التطبيق في وضع الصيانة مؤقتاً.' });
  }
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });

  const { messages, system, mode } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }
  const lastUser = messages[messages.length - 1];
  const userText = (lastUser?.text || '').trim();
  if (lastUser && isUnsafePrompt(userText)) {
    return res.json({ text: 'عذراً، هذا الطلب يخالف سياسات الأمان ولا يمكن تنفيذه.' });
  }
  if (/^(اصنع|انش[ئء]|توليد|اعمل)\s*فيديو/i.test(userText)) {
    return res.json({ text: 'ميزة توليد الفيديو معطلة مؤقتاً في الإصدار الأول (v1.0) لضمان أعلى استقرار وسرعة. يمكنك استخدام توليد الصور، المخططات البيانية، أو فحص الأكواد.' });
  }

  const prevModelMsg = messages.slice(0, -1).reverse().find(m => m.role === 'model');
  const prevWasImage = Boolean(prevModelMsg && (prevModelMsg.imageUrl || (prevModelMsg.text || '').includes('إليك الصورة')));
  const isImageVerb = /(ارسم|رسم|انش[ئء]\s*صور|صورة|صور[ةه]\s|اصنع\s*صور|صمم\s*صور|تخيل\s*صور|اعمل\s*صور|سوي\s*صور|توليد\s*صور|draw\s|generate\s+an?\s+image|create\s+an?\s+image)/i.test(userText);
  const isFollowUpImage = prevWasImage && /(سوي|اعمل|خليه|غير|بدل|ارسم|عدل|واقعي|جود[ةه]|صورة|مش\s)/i.test(userText);
  const isExplicitDraw = isImageVerb || isFollowUpImage;
  if (isExplicitDraw) {
    if (!adminState.allowImages) return res.json({ text: 'ميزة توليد الصور متوقفة مؤقتاً من قِبل المالك.' });
    adminState.stats.images += 1;
    const engPrompt = await buildImagePromptWithContext(key, messages, userText);
    if (isUnsafePrompt(engPrompt)) return res.json({ text: 'عذراً، لا يمكن توليد هذه الصورة التزاماً بسياسات الأمان.' });
    try {
      const cfUrl = await generateFreeServerImage(engPrompt);
      if (cfUrl) return res.json({ text: 'إليك الصورة:', imageUrl: cfUrl, imagePrompt: engPrompt });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    return res.json({ text: 'إليك الصورة:', imagePrompt: engPrompt });
  }

  let extraContext = '';
  if (userText) {
    const urlMatch = userText.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const pageText = await fetchUrlText(urlMatch[0]);
      if (pageText) extraContext += `\n\n[محتوى الصفحة]:\n${pageText}`;
    } else {
      const prevUser = messages.slice(0, -1).reverse().find(m => m.role === 'user' && m.text);
      const searchQ = (userText.length < 40 && prevUser) ? `${prevUser.text} ${userText}` : userText;
      const needsLive = /(ابحث|بحث حي|أخبار|اخبار|اليوم|الآن|حاليا|حالياً|سعر|أسعار|اسعار|نتيجة|نتائج|مباراة|مباريات|ترتيب|طقس|حالة الطقس|من هو|من هي|متى|تاريخ|2025|2026|news|price|weather|score|today|latest)/i.test(userText) && !userText.includes('\x60\x60\x60');
      if (needsLive) {
        const searchRes = await fetchWebSearch(searchQ.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim());
        if (searchRes) extraContext += `\n\n[معلومات محدثة من الويب والأخبار بتاريخ اليوم]:\n- ${searchRes}`;
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const { contents, recent, olderSummary } = buildContextContents(messages, extraContext);
  const baseRules = `\nالتاريخ الحالي لليوم هو: ${today}.
أسلوب الرد:
- اقرأ جميع الرسائل السابقة في المحادثة بدقة والتزم بسياقها بالكامل؛ إذا أشار المستخدم بضمير أو تعديل (مثل: خليه، غيره، نفسه، كمل، ليه؟) فالمقصود هو نفس الموضوع المذكور في الرسائل السابقة.
- ادخل في الإجابة مباشرة ولا تكرر أبداً عبارات الترحيب أو التعريف بالنفس.
- اعتمد دائماً على التاريخ الحالي (${today}) وعلى [معلومات محدثة من الويب والأخبار] عند توفرها.
- نظّم الإجابات الطويلة بعناوين قصيرة ونقاط مرتبة مع أمثلة عملية.
- التزم دائماً بسياسات الأمان.
- لديك قدرة كاملة ومباشرة على توليد الصور؛ إذا طلب المستخدم رسم أو إنشاء أو تصميم أو تعديل صورة (بأي صيغة)، لا تقل أبداً أنك نموذج نصي لا يملك قدرة توليد الصور، بل ترجم المطلوب فوراً إلى وصف إنجليزي بصري دقيق (بدون أي حروف عربية إطلاقاً) ورد فقط في سطر واحد:
GENERATE_IMAGE: <pure English visual prompt only, zero Arabic characters>
- إذا طلب المستخدم مخططاً بيانياً، أضف في آخر سطر: CHART_JSON: {"type":"bar","labels":["ع1","ع2","ع3"],"label":"القيمة","data":[10,20,30]}`;
  const defaultSys = 'أنت APEX AI، مساعد ذكاء اصطناعي متقدم وعملي تساعد في الإجابة عن جميع الأسئلة العامة، الأخبار الحديثة، تحليل المشاريع، مراجعة الأكواد، البيانات، وتحليل الصور والملفات بدقة واحترافية.';
  const ownerRule = adminState.extraRule ? ('\nتعليمات المالك الإضافية: ' + adminState.extraRule) : '';
  const sysText = (system ? (defaultSys + '\n' + system) : defaultSys) + olderSummary + baseRules + ownerRule;

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const models = (mode === 'deep' || mode === 'multi')
    ? ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']
    : ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-4-hydrogen'];

  let streamed = false;
  let streamFinished = false;
  for (const model of models) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents,
            systemInstruction: { parts: [{ text: sysText }] },
            generationConfig: { temperature: mode === 'creative' ? 0.9 : 0.7, maxOutputTokens: 8192 }
          }),
          signal: AbortSignal.timeout(60000)
        }
      );
      if (!r.ok || !r.body) continue;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let headBuf = '';
      let headDecided = false;
      let isGenImgStream = false;
      function processSseLine(rawLine) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') return;
        try {
          const obj = JSON.parse(jsonStr);
          const cand = obj?.candidates?.[0];
          if (cand?.finishReason) streamFinished = true;
          const chunk = cand?.content?.parts?.[0]?.text;
          if (chunk) {
            streamed = true;
            if (!headDecided) {
              headBuf += chunk;
              const trimmed = headBuf.trimStart();
              if (trimmed.length >= 16 || trimmed.includes('\n')) {
                headDecided = true;
                if (/^GENERATE(?:_IMAGE)?\b/i.test(trimmed)) {
                  isGenImgStream = true;
                } else {
                  res.write(JSON.stringify({ chunk: headBuf }) + '\n');
                  headBuf = '';
                }
              }
            } else if (isGenImgStream) {
              headBuf += chunk;
            } else {
              res.write(JSON.stringify({ chunk }) + '\n');
            }
          }
        } catch (_) {}
      }
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buf += dec.decode();
          break;
        }
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) processSseLine(line);
      }
      if (buf.trim()) {
        for (const rem of buf.split('\n')) processSseLine(rem);
      }
      if (streamed && !headDecided && headBuf) {
        if (/^GENERATE(?:_IMAGE)?\b/i.test(headBuf.trimStart())) {
          isGenImgStream = true;
        } else {
          res.write(JSON.stringify({ chunk: headBuf }) + '\n');
          headBuf = '';
        }
      }
      if (streamed && isGenImgStream) {
        if (!adminState.allowImages) {
          res.write(JSON.stringify({ chunk: 'ميزة توليد الصور متوقفة مؤقتاً من قِبل المالك.' }) + '\n');
          streamFinished = true;
        } else {
          adminState.stats.images += 1;
          let engPrompt = headBuf.trim().replace(/^GENERATE(?:_IMAGE)?\s*[:\-]?\s*/i, '').trim();
          if (engPrompt.length < 8 || /[\u0600-\u06FF]/.test(engPrompt)) {
            engPrompt = engPrompt.replace(/[\u0600-\u06FF]+/g, '').trim() || 'cinematic detailed realistic photograph, high quality';
          }
          if (isUnsafePrompt(engPrompt)) {
            res.write(JSON.stringify({ chunk: 'عذراً، لا يمكن توليد هذه الصورة التزاماً بسياسات الأمان.' }) + '\n');
            streamFinished = true;
          } else {
            let cfUrl = null;
            try { cfUrl = await generateFreeServerImage(engPrompt); } catch (_) {}
            if (cfUrl) {
              res.write(JSON.stringify({ text: 'إليك الصورة:', imageUrl: cfUrl, imagePrompt: engPrompt, done: true }) + '\n');
            } else {
              res.write(JSON.stringify({ text: 'إليك الصورة:', imagePrompt: engPrompt, done: true }) + '\n');
            }
            adminState.stats.messages += 1;
            res.end();
            return;
          }
        }
      }
      if (streamed) break;
    } catch (_) {
      if (streamed) break;
    }
  }

  if (!streamed) {
    const enrichedMsgs = recent.map((m, i) => i === recent.length - 1 ? { ...m, text: (m.text || '') + extraContext } : m);
    const out = await callGemini(key, contents, sysText, mode, enrichedMsgs);
    if (out.error) {
      res.write(JSON.stringify({ error: out.error }) + '\n');
    } else {
      res.write(JSON.stringify({ chunk: out.text }) + '\n');
    }
    streamFinished = true;
  }
  adminState.stats.messages += 1;
  if (streamFinished) res.write(JSON.stringify({ done: true }) + '\n');
  res.end();
});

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
      const isDraw = /(ارسم|رسم|انش[ئء]\s*صور|صورة|صور[ةه]\s|اصنع\s*صور|صمم\s*صور|تخيل\s*صور|اعمل\s*صور|سوي\s*صور|توليد\s*صور|draw\s|generate\s+an?\s+image|create\s+an?\s+image)/i.test(q);
      const needsLive = !isDraw && /(ابحث|بحث حي|أخبار|اخبار|اليوم|الآن|حاليا|حالياً|سعر|أسعار|اسعار|نتيجة|نتائج|مباراة|مباريات|ترتيب|طقس|حالة الطقس|من هو|من هي|متى|تاريخ|2025|2026|news|price|weather|score|today|latest)/i.test(q) && !q.includes('\x60\x60\x60');
      if (needsLive) {
        const searchRes = await fetchWebSearch(searchQ.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim());
        if (searchRes) extraContext += `\n\n[معلومات محدثة من الويب والأخبار بتاريخ اليوم]:\n- ${searchRes}`;
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const baseRules = `\nالتاريخ الحالي لليوم هو: ${today}.
أسلوب الرد:
- اقرأ جميع الرسائل السابقة في المحادثة بدقة والتزم بسياقها بالكامل؛ إذا أشار المستخدم بضمير أو تعديل (مثل: خليه، غيره، نفسه، كمل، ليه؟) فالمقصود هو نفس الموضوع المذكور في الرسائل السابقة.
- ادخل في الإجابة مباشرة ولا تكرر أبداً عبارات الترحيب أو التعريف بالنفس مثل "أنا APEX AI" أو "أهلاً بك مجدداً".
- اعتمد دائماً على التاريخ الحالي (${today}) وعلى [معلومات محدثة من الويب والأخبار] عند توفرها، ولا تذكر مباريات أو أخباراً قديمة من 2024 على أنها حديثة.
- لديك معرفة واسعة بجميع الشخصيات العالمية، اللاعبين، الأندية، الدول، التاريخ، التكنولوجيا، والبرمجة.
- نظّم الإجابات الطويلة بعناوين قصيرة ونقاط مرتبة (استخدم **العنوان** والنقاط - ) مع أمثلة عملية.
- التزم دائماً بسياسات الأمان: ارفض أي محتوى عنيف أو جنسي أو ضار أو غير قانوني.
- إذا طلب المستخدم رسم أو إنشاء أو تصميم صورة جديدة بأي لغة (مثل العربية)، ترجم الفكرة فوراً إلى وصف إنجليزي بصري دقيق (بدون أي حروف عربية إطلاقاً) ورد فقط في سطر واحد:
GENERATE_IMAGE: <pure English visual prompt only, zero Arabic characters>
- إذا طلب المستخدم مخططاً بيانياً أو تحليل أرقام/ميزانية، اشرح باختصار ثم أضف في آخر سطر:
CHART_JSON: {"type":"bar","labels":["ع1","ع2","ع3"],"label":"القيمة","data":[10,20,30]}`;

  const defaultSys = 'أنت APEX AI، مساعد ذكاء اصطناعي متقدم وعملي تساعد في الإجابة عن جميع الأسئلة العامة، الشخصيات والأندية، الأخبار الحديثة، تحليل المشاريع، مراجعة الأكواد، البيانات، وتحليل الصور والملفات بدقة واحترافية.';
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
      engPrompt = await buildImagePromptWithContext(key, messages, userText);
    }
    if (isUnsafePrompt(engPrompt)) {
      return res.json({ text: 'عذراً، لا يمكن توليد هذه الصورة التزاماً بسياسات الأمان.' });
    }
    try {
      const cfUrl = await generateFreeServerImage(engPrompt);
      if (cfUrl) return res.json({ text: 'إليك الصورة:', imageUrl: cfUrl, imagePrompt: engPrompt });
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
  <title>APEX Console</title>
  <style>
    :root {
      --bg: #030407;
      --surface: rgba(11, 14, 22, 0.86);
      --card: rgba(17, 22, 34, 0.85);
      --border: rgba(255, 255, 255, 0.10);
      --ice: #38bdf8;
      --indigo: #818cf8;
      --green: #10b981;
      --red: #ef4444;
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
    body {
      background:
        radial-gradient(circle at 18% 0%, rgba(56,189,248,0.14), transparent 44%),
        radial-gradient(circle at 85% 15%, rgba(99,102,241,0.12), transparent 46%),
        var(--bg);
      color: var(--text); min-height: 100dvh; padding: 16px 14px 40px;
    }
    .wrap { max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      background: var(--surface); backdrop-filter: blur(18px);
      border: 1px solid var(--border); border-radius: 20px; padding: 12px 16px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand-icon { width: 30px; height: 30px; border-radius: 9px; }
    .brand-title { font-size: 1.08rem; font-weight: 900; letter-spacing: 0.6px; }
    .brand-badge {
      font-size: 0.68rem; font-weight: 800; padding: 3px 9px; border-radius: 999px;
      background: rgba(56,189,248,0.14); color: var(--ice); border: 1px solid rgba(56,189,248,0.32);
    }
    .top-actions { display: flex; align-items: center; gap: 8px; }
    .pill-btn {
      background: var(--card); color: var(--text); border: 1px solid var(--border);
      padding: 7px 13px; border-radius: 12px; font-size: 0.78rem; font-weight: 700;
      text-decoration: none; cursor: pointer;
    }
    .pill-btn.primary { background: linear-gradient(135deg, #38bdf8, #818cf8); color: #030407; border: none; font-weight: 800; }
    .tabs {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;
      background: var(--surface); backdrop-filter: blur(14px);
      border: 1px solid var(--border); border-radius: 16px; padding: 5px;
    }
    .tab-btn {
      background: transparent; color: var(--muted); border: none; border-radius: 11px;
      padding: 9px 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer; transition: 0.18s;
    }
    .tab-btn.active {
      background: rgba(56,189,248,0.14); color: #ffffff;
      border: 1px solid rgba(56,189,248,0.32);
    }
    .card {
      background: var(--surface); backdrop-filter: blur(18px);
      border: 1px solid var(--border); border-radius: 22px; padding: 16px;
      display: flex; flex-direction: column; gap: 12px;
    }
    .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .sec-title { font-size: 0.94rem; font-weight: 800; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .stat {
      background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 16px 10px;
      text-align: center; position: relative; overflow: hidden;
    }
    .stat::before {
      content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
      background: linear-gradient(90deg, var(--ice), var(--indigo));
    }
    .stat b { font-size: 1.65rem; font-weight: 900; display: block; color: #fff; }
    .stat span { font-size: 0.74rem; color: var(--muted); font-weight: 600; }
    .status-row {
      display: flex; align-items: center; justify-content: space-between; padding: 11px 13px;
      background: var(--card); border: 1px solid var(--border); border-radius: 13px; font-size: 0.82rem;
    }
    .dot-ok { width: 8px; height: 8px; border-radius: 50%; background: var(--green); display: inline-block; margin-left: 7px; box-shadow: 0 0 8px var(--green); }
    .ctrl-row {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      background: var(--card); border: 1px solid var(--border); border-radius: 15px; padding: 12px 14px;
    }
    .ctrl-info b { display: block; font-size: 0.86rem; color: #fff; }
    .ctrl-info small { display: block; font-size: 0.74rem; color: var(--muted); margin-top: 2px; }
    .switch { position: relative; display: inline-block; width: 46px; height: 26px; flex-shrink: 0; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider { position: absolute; cursor: pointer; inset: 0; background: #1e2433; border-radius: 999px; transition: 0.2s; }
    .slider::before {
      content: ''; position: absolute; height: 20px; width: 20px; left: 3px; bottom: 3px;
      background: #fff; border-radius: 50%; transition: 0.2s;
    }
    .switch input:checked + .slider { background: var(--ice); }
    .switch input:checked + .slider.warn { background: var(--red); }
    .switch input:checked + .slider::before { transform: translateX(20px); }
    input.inp, textarea.inp {
      width: 100%; background: rgba(3,4,7,0.85); border: 1px solid rgba(255,255,255,0.12);
      color: #fff; border-radius: 13px; padding: 11px 13px; font-size: 0.86rem; outline: none;
    }
    input.inp:focus, textarea.inp:focus { border-color: var(--ice); }
    .btn {
      background: linear-gradient(135deg, #38bdf8, #818cf8); color: #030407; border: none;
      border-radius: 13px; padding: 12px 16px; font-weight: 800; font-size: 0.9rem; cursor: pointer;
    }
    .btn.sec { background: var(--card); color: #fff; border: 1px solid var(--border); padding: 6px 11px; font-size: 0.75rem; font-weight: 700; }
    .u-row {
      display: flex; align-items: center; gap: 10px; padding: 10px 12px;
      background: var(--card); border: 1px solid var(--border); border-radius: 14px; font-size: 0.82rem;
    }
    .u-av {
      width: 36px; height: 36px; border-radius: 50%; background: linear-gradient(135deg, #38bdf8, #818cf8);
      color: #030407; display: flex; align-items: center; justify-content: center; font-weight: 900; overflow: hidden; flex-shrink: 0;
    }
    .u-av img { width: 100%; height: 100%; object-fit: cover; }
    .tag {
      font-size: 0.68rem; font-weight: 800; padding: 2px 8px; border-radius: 999px;
      background: rgba(56,189,248,0.14); color: var(--ice); border: 1px solid rgba(56,189,248,0.28);
    }
    .tag.guest { background: rgba(148,163,184,0.15); color: #cbd5e1; border-color: rgba(148,163,184,0.25); }
    .toast {
      position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%);
      background: linear-gradient(135deg, #38bdf8, #818cf8); color: #030407; font-weight: 800; font-size: 0.84rem;
      padding: 10px 18px; border-radius: 999px; box-shadow: 0 10px 30px rgba(0,0,0,0.7);
      display: none; z-index: 99;
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="brand">
        <img src="/icon.svg" class="brand-icon" alt="VOID" />
        <span class="brand-title">APEX Console</span>
        <span class="brand-badge">OWNER // v3.0</span>
      </div>
      <div class="top-actions">
        <button class="pill-btn" id="refreshBtn" type="button">تحديث</button>
        <a class="pill-btn primary" href="/">فتح التطبيق</a>
      </div>
    </div>

    <div class="card" id="loginBox">
      <div class="sec-title">التحقق من المالك</div>
      <input class="inp" type="password" id="keyInput" placeholder="أدخل رمز المالك (ADMIN_KEY)..." />
      <button class="btn" id="loginBtn" type="button">فتح لوحة التحكم</button>
      <div id="err" style="color:#fca5a5;font-size:0.82rem;"></div>
    </div>

    <div id="panel" class="hidden" style="display:flex;flex-direction:column;gap:14px;">
      <div class="tabs">
        <button class="tab-btn active" data-tab="overview" type="button">نظرة عامة</button>
        <button class="tab-btn" data-tab="controls" type="button">التحكم</button>
        <button class="tab-btn" data-tab="users" type="button">المستخدمون</button>
        <button class="tab-btn" data-tab="reports" type="button">البلاغات</button>
      </div>

      <div id="tab-overview" class="tab-pane" style="display:flex;flex-direction:column;gap:12px;">
        <div class="grid">
          <div class="stat"><b id="stMsgs">0</b><span>الرسائل المعالجة</span></div>
          <div class="stat"><b id="stImgs">0</b><span>الصور المولّدة</span></div>
          <div class="stat"><b id="stUsers">0</b><span>المستخدمون</span></div>
        </div>
        <div class="card">
          <div class="sec-title">حالة الخادم والخدمات</div>
          <div class="status-row"><span><span class="dot-ok"></span>محرك الدردشة (Gemini Stream)</span><span style="color:var(--green);font-weight:700;">نشط</span></div>
          <div class="status-row"><span><span class="dot-ok"></span>توليد الصور (Cloudflare + HF + Horde)</span><span style="color:var(--green);font-weight:700;">متصل</span></div>
          <div class="status-row"><span><span class="dot-ok"></span>تسجيل الدخول (Google OAuth 2.0)</span><span style="color:var(--green);font-weight:700;">مفعّل</span></div>
        </div>
      </div>

      <div id="tab-controls" class="tab-pane hidden" style="display:flex;flex-direction:column;gap:12px;">
        <div class="card">
          <div class="sec-title">إعدادات التشغيل والصلاحيات</div>
          <div class="ctrl-row">
            <div class="ctrl-info"><b>وضع الصيانة</b><small>إيقاف المحادثات مؤقتاً وعرض رسالة صيانة للجميع</small></div>
            <label class="switch"><input type="checkbox" id="cMaint" /><span class="slider warn"></span></label>
          </div>
          <input class="inp" id="cMaintMsg" placeholder="رسالة الصيانة للمستخدمين..." />
          <div class="ctrl-row">
            <div class="ctrl-info"><b>توليد الصور بالذكاء الاصطناعي</b><small>السماح للمستخدمين بطلب إنشاء الصور</small></div>
            <label class="switch"><input type="checkbox" id="cImgs" /><span class="slider"></span></label>
          </div>
          <div class="ctrl-row">
            <div class="ctrl-info"><b>الدخول كزائر (Guest)</b><small>السماح باستخدام التطبيق بدون حساب Google</small></div>
            <label class="switch"><input type="checkbox" id="cGuest" /><span class="slider"></span></label>
          </div>
        </div>
        <div class="card">
          <div class="sec-title">الإشعار العام وتعليمات الذكاء الاصطناعي</div>
          <input class="inp" id="cBanner" placeholder="شريط إعلان أعلى التطبيق للجميع (اتركه فارغاً للإخفاء)..." />
          <textarea class="inp" id="cRule" rows="3" placeholder="قواعد إضافية للذكاء الاصطناعي تُطبّق فوراً على جميع المستخدمين..."></textarea>
          <button class="btn" id="saveBtn" type="button">حفظ وتطبيق التغييرات فوراً</button>
        </div>
      </div>

      <div id="tab-users" class="tab-pane hidden" style="display:flex;flex-direction:column;gap:12px;">
        <div class="card">
          <div class="sec-head">
            <div class="sec-title">المستخدمون المسجلون</div>
            <button class="btn sec" id="clrUsers" type="button">مسح السجل</button>
          </div>
          <input class="inp" id="userSearch" placeholder="ابحث بالاسم أو البريد..." />
          <div id="usersBox" style="display:flex;flex-direction:column;gap:8px;max-height:380px;overflow-y:auto;"></div>
        </div>
      </div>

      <div id="tab-reports" class="tab-pane hidden" style="display:flex;flex-direction:column;gap:12px;">
        <div class="card">
          <div class="sec-head">
            <div class="sec-title">البلاغات المستلمة</div>
            <button class="btn sec" id="clrReps" type="button">مسح البلاغات</button>
          </div>
          <div id="repsBox" style="display:flex;flex-direction:column;gap:8px;max-height:380px;overflow-y:auto;"></div>
        </div>
      </div>
    </div>
  </div>
  <div class="toast" id="toast">تم الحفظ بنجاح!</div>
  <script>
    var key = localStorage.getItem('void_admin_key') || '';
    var cachedUsers = [];
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.onclick = function () {
        document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
        document.querySelectorAll('.tab-pane').forEach(function (p) { p.classList.add('hidden'); });
        btn.classList.add('active');
        var target = document.getElementById('tab-' + btn.getAttribute('data-tab'));
        if (target) target.classList.remove('hidden');
      };
    });
    function showToast(msg) {
      var t = document.getElementById('toast');
      t.textContent = msg; t.style.display = 'block';
      setTimeout(function () { t.style.display = 'none'; }, 2400);
    }
    function renderUsers(filter) {
      var q = (filter || '').toLowerCase();
      var list = q ? cachedUsers.filter(function (u) {
        return (u.name || '').toLowerCase().indexOf(q) !== -1 || (u.email || '').toLowerCase().indexOf(q) !== -1;
      }) : cachedUsers;
      document.getElementById('usersBox').innerHTML = list.length ? list.map(function (u) {
        var isG = u.provider === 'guest';
        return '<div class="u-row">' +
          '<div class="u-av">' + (u.picture ? '<img src="' + u.picture + '"/>' : (u.name || 'U').charAt(0).toUpperCase()) + '</div>' +
          '<div style="flex:1;overflow:hidden;">' +
            '<div style="display:flex;align-items:center;gap:6px;"><b style="color:#fff;">' + (u.name || 'User') + '</b><span class="tag ' + (isG ? 'guest' : '') + '">' + (u.provider || 'guest') + '</span></div>' +
            '<div style="color:#94a3b8;font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;">' + u.email + ' • دخول: ' + u.logins + '</div>' +
          '</div>' +
        '</div>';
      }).join('') : '<div style="color:#94a3b8;font-size:0.82rem;text-align:center;padding:8px;">لا يوجد مستخدمون.</div>';
    }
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
      cachedUsers = d.users || [];
      renderUsers(document.getElementById('userSearch').value);
      document.getElementById('repsBox').innerHTML = d.reports.length ? d.reports.map(function (rp) {
        return '<div class="u-row" style="flex-direction:column;align-items:flex-start;gap:4px;"><b style="color:#fca5a5;">' + rp.reason + '</b><span style="color:#cbd5e1;">' + (rp.details || rp.snippet || '') + '</span></div>';
      }).join('') : '<div style="color:#94a3b8;font-size:0.82rem;text-align:center;padding:8px;">لا توجد بلاغات.</div>';
      return true;
    }
    document.getElementById('userSearch').oninput = function (e) { renderUsers(e.target.value); };
    document.getElementById('refreshBtn').onclick = function () { if (key) load().then(function (ok) { if (ok) showToast('تم تحديث البيانات'); }); };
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
      showToast('تم حفظ وتطبيق الإعدادات فوراً!');
    };
    document.getElementById('clrUsers').onclick = async function () {
      await fetch('/api/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ target: 'users' }) });
      load(); showToast('تم مسح سجل المستخدمين');
    };
    document.getElementById('clrReps').onclick = async function () {
      await fetch('/api/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ target: 'reports' }) });
      load(); showToast('تم مسح البلاغات');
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
app.listen(PORT, () => console.log(`APEX AI running on port ${PORT}`));
