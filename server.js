const express = require('express');
const path = require('path');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (_, res) => res.json({ ok: true }));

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
    return res.json({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || ''
    });
  } catch (e) {
    const payload = decodeJwtPayload(credential);
    if (payload && payload.email && (!process.env.GOOGLE_CLIENT_ID || payload.aud === process.env.GOOGLE_CLIENT_ID)) {
      return res.json({
        name: payload.name || payload.email.split('@')[0],
        email: payload.email,
        picture: payload.picture || ''
      });
    }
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
  console.log('[CONTENT REPORT]', {
    time: new Date().toISOString(),
    reason: String(reason || 'unspecified').slice(0, 100),
    details: String(details || '').slice(0, 300),
    snippet: String(snippet || '').slice(0, 200)
  });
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
      const t = m[1].replace(/<![CDATA[|]]>/g, '').trim();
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
      const needsLive = !isGreetingOrDraw && searchQ.length >= 4 && !/```/.test(q);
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
  const sysText = (system ? (defaultSys + '\n' + system) : defaultSys) + baseRules;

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
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`VOID AI running on port ${PORT}`));
