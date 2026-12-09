'use strict';

/**
 * APEX AI - server.js (v2.0 - Secure Rewrite)
 * إعادة كتابة منظمة وآمنة للخادم.
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;

/* ============================================================
   1) الإعدادات الأساسية والأمان
   ============================================================ */

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PROD = NODE_ENV === 'production';

// مفتاح توقيع JWT: يجب أن يكون موجوداً في Render.
// إن لم يوجد، نولّد واحداً مؤقتاً (تحذير: كل restart يغيّره).
const JWT_SECRET = process.env.JWT_SECRET || (() => {
  console.warn('[WARN] JWT_SECRET غير مضبوط. استخدم متغير بيئة في Render!');
  return crypto.randomBytes(32).toString('hex');
})();

// كلمة سر المالك: لم تعد تُرسل للمتصفح أبداً.
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'iyedxsonic1@gmail.com')
  .toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

function isOwnerEmail(email) {
  return ADMIN_EMAILS.includes(String(email || '').toLowerCase().trim());
}

// بيانات التشغيل في الذاكرة (سيتم استبدالها بقاعدة بيانات لاحقاً)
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

/* ============================================================
   2) Middleware الأمان
   ============================================================ */

app.use(helmet({
  contentSecurityPolicy: false, // نعطّلها لأن index.html يستخدم inline scripts
  crossOriginEmbedderPolicy: false
}));

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// حدود الطلبات
const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'طلبات كثيرة جداً، انتظر قليلاً.' }
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { error: 'تجاوزت حد الرسائل، انتظر دقيقة.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'محاولات دخول كثيرة، انتظر 15 دقيقة.' }
});

app.use('/api/', generalLimiter);
app.use('/api/chat', chatLimiter);
app.use('/api/chat-stream', chatLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/track-login', authLimiter);

// الملفات الثابتة
app.use(express.static(path.join(__dirname, 'public')));

/* ============================================================
   3) أدوات مساعدة
   ============================================================ */

function signToken(email, isOwner) {
  return jwt.sign(
    { email, isOwner },
    JWT_SECRET,
    { expiresIn: '7d', issuer: 'apex-ai' }
  );
}

function requireOwner(req, res, next) {
  // أولاً: جرّب JWT في cookie
  const token = req.cookies?.apex_token;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET, { issuer: 'apex-ai' });
      if (payload.isOwner) {
        req.ownerEmail = payload.email;
        return next();
      }
    } catch (_) { /* تابع للطريقة الثانية */ }
  }
  // ثانياً: مفتاح يدوي (اختياري، عبر متغير بيئة)
  const manualKey = process.env.ADMIN_KEY;
  if (manualKey && req.headers['x-admin-key']) {
    const a = Buffer.from(req.headers['x-admin-key']);
    const b = Buffer.from(manualKey);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      req.ownerEmail = 'manual';
      return next();
    }
  }
  return res.status(401).json({ error: 'غير مصرح.' });
}

function safeString(v, max = 500) {
  return String(v == null ? '' : v).slice(0, max);
}

/* ============================================================
   4) المسارات الأساسية
   ============================================================ */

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

app.get('/api/auth-config', (_, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' });
});

/* ============================================================
   5) المصادقة (Google) - تحقق حقيقي فقط
   ============================================================ */

async function verifyGoogleToken(idToken) {
  // التحقق الرسمي من Google (وليس فك تشفير محلي)
  const r = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    { signal: AbortSignal.timeout(8000) }
  );
  if (!r.ok) throw new Error('token_invalid');
  const info = await r.json();
  if (!info.email) throw new Error('no_email');
  if (info.email_verified !== 'true' && info.email_verified !== true) {
    throw new Error('email_not_verified');
  }
  if (process.env.GOOGLE_CLIENT_ID && info.aud !== process.env.GOOGLE_CLIENT_ID) {
    throw new Error('aud_mismatch');
  }
  return info;
}

app.post('/api/auth/google', async (req, res) => {
  const { credential } = req.body || {};
  if (!credential || typeof credential !== 'string') {
    return res.status(400).json({ error: 'رمز التحقق مفقود.' });
  }
  try {
    const info = await verifyGoogleToken(credential);
    const owner = isOwnerEmail(info.email);
    const token = signToken(info.email, owner);

    res.cookie('apex_token', token, {
      httpOnly: true,
      secure: IS_PROD,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/'
    });

    // سجّل المستخدم (بدون إرسال أي مفتاح)
    recordUser({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      provider: 'google'
    });

    return res.json({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      isOwner: owner
      // ⚠️ لا adminKey بعد الآن
    });
  } catch (e) {
    return res.status(401).json({ error: 'تعذر التحقق من حساب Google.' });
  }
});

app.post('/api/auth/google-token', async (req, res) => {
  const { access_token } = req.body || {};
  if (!access_token || typeof access_token !== 'string') {
    return res.status(400).json({ error: 'رمز الوصول مفقود.' });
  }
  try {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { 'Authorization': `Bearer ${access_token}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) throw new Error('invalid');
    const info = await r.json();
    if (!info.email) throw new Error('no_email');

    const owner = isOwnerEmail(info.email);
    const token = signToken(info.email, owner);

    res.cookie('apex_token', token, {
      httpOnly: true,
      secure: IS_PROD,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/'
    });

    recordUser({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      provider: 'google'
    });

    return res.json({
      name: info.name || info.email.split('@')[0],
      email: info.email,
      picture: info.picture || '',
      isOwner: owner
    });
  } catch (e) {
    return res.status(401).json({ error: 'تعذر جلب بيانات حساب Google.' });
  }
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('apex_token', { path: '/' });
  res.json({ ok: true });
});

// ✅ مسار track-login أصبح آمناً: لا يمنح أي صلاحية، فقط يسجل الزوار
app.post('/api/track-login', (req, res) => {
  const { name, email, picture, provider } = req.body || {};
  if (!email) return res.status(400).json({ error: 'البريد مطلوب.' });
  // ⚠️ لا نصدّق isOwner هنا أبداً. المالك يُحدد فقط عبر Google.
  const isGuest = String(provider) === 'guest';
  if (!isGuest) {
    return res.json({ ok: true, isOwner: false });
  }
  recordUser({
    name: safeString(name, 60) || 'زائر',
    email: safeString(email, 120),
    picture: safeString(picture, 300),
    provider: 'guest'
  });
  res.json({ ok: true, isOwner: false });
});

function recordUser({ name, email, picture, provider }) {
  const id = String(email || 'guest').toLowerCase().slice(0, 120);
  const now = new Date().toISOString();
  const existing = adminState.users.find(u => u.id === id);
  if (existing) {
    existing.name = safeString(name, 60) || existing.name;
    existing.picture = safeString(picture, 300) || existing.picture;
    existing.lastSeen = now;
    existing.logins += 1;
  } else {
    adminState.users.unshift({
      id,
      name: safeString(name, 60) || 'زائر',
      email: safeString(email, 120),
      picture: safeString(picture, 300),
      provider: safeString(provider, 20) || 'guest',
      firstSeen: now,
      lastSeen: now,
      logins: 1
    });
    if (adminState.users.length > 200) adminState.users.length = 200;
  }
}

/* ============================================================
   6) لوحة المالك
   ============================================================ */

app.get('/api/admin/data', requireOwner, (_, res) => {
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

app.post('/api/admin/settings', requireOwner, (req, res) => {
  const b = req.body || {};
  if (typeof b.maintenance === 'boolean') adminState.maintenance = b.maintenance;
  if (typeof b.maintenanceMsg === 'string') adminState.maintenanceMsg = safeString(b.maintenanceMsg, 200);
  if (typeof b.allowImages === 'boolean') adminState.allowImages = b.allowImages;
  if (typeof b.allowGuest === 'boolean') adminState.allowGuest = b.allowGuest;
  if (typeof b.banner === 'string') adminState.banner = safeString(b.banner, 220);
  if (typeof b.extraRule === 'string') adminState.extraRule = safeString(b.extraRule, 600);
  res.json({ ok: true });
});

app.post('/api/admin/clear', requireOwner, (req, res) => {
  const { target } = req.body || {};
  if (target === 'reports') adminState.reports = [];
  if (target === 'users') adminState.users = [];
  res.json({ ok: true });
});/* ============================================================
   7) فلترة المحتوى والبحث
   ============================================================ */

function isUnsafePrompt(text) {
  if (!text) return false;
  const blocked = /(porn|nude|nsfw|sexually explicit|gore|beheading|suicide|self-harm|make a bomb|how to kill|اباحية|إباحي|عري|انتحار|إيذاء النفس|صنع قنبلة|قتل شخص)/i;
  return blocked.test(text);
}

async function fetchUrlText(url) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000)
    });
    const html = await r.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000);
  } catch (_) {
    return '';
  }
}

async function fetchNewsRss(query) {
  try {
    const r = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=ar&gl=EG&ceid=EG:ar`,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(4500) }
    );
    const xml = await r.text();
    const items = [];
    const re = /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/gi;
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
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4500)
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

/* ============================================================
   8) توليد الصور
   ============================================================ */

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
  const data = await r.json().catch(() => ({}));
  if (r.ok && data?.result?.image) {
    return `data:image/jpeg;base64,${data.result.image}`;
  }
  return null;
}

async function generateHuggingFaceImage(prompt) {
  const hf = process.env.HF_TOKEN;
  if (!hf) return null;
  try {
    const cleanEng = prompt.replace(/[\u0600-\u06FF]/g, '').trim() || 'modern futuristic digital art';
    const safePrompt = `${cleanEng}, ultra detailed, sharp focus, natural lighting, photorealistic`;
    const r = await fetch(
      'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${hf}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ inputs: safePrompt }),
        signal: AbortSignal.timeout(30000)
      }
    );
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
      'Client-Agent': 'APEXAI:2.0:apexai'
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
        headers: { 'Client-Agent': 'APEXAI:2.0:apexai' },
        signal: AbortSignal.timeout(6000)
      });
      const chk = await chkRes.json();
      if (chk.faulted || chk.is_possible === false) return null;
      if (chk.done) {
        const stRes = await fetch(`https://aihorde.net/api/v2/generate/status/${startData.id}`, {
          headers: { 'Client-Agent': 'APEXAI:2.0:apexai' },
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

/* ============================================================
   9) Gemini API
   ============================================================ */

// أسماء النماذج الحقيقية (تم تصحيحها)
const GEMINI_MODELS_FAST = [
  'gemini-1.5-flash',
  'gemini-1.5-flash-8b',
  'gemini-2.0-flash-exp'
];
const GEMINI_MODELS_DEEP = [
  'gemini-1.5-pro',
  'gemini-2.0-flash-exp',
  'gemini-1.5-flash'
];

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
  const models = (mode === 'deep' || mode === 'multi') ? GEMINI_MODELS_DEEP : GEMINI_MODELS_FAST;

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
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key
            },
            body: JSON.stringify({
              contents,
              systemInstruction: { parts: [{ text: sysText }] },
              safetySettings,
              generationConfig: {
                temperature: mode === 'creative' ? 0.9 : 0.7,
                maxOutputTokens: 4096
              }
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
      } catch (e) {
        lastErr = e.message;
      }
    }
  }

  if (rawMessages) {
    const cfFallback = await callCloudflareText(rawMessages, sysText);
    if (cfFallback && cfFallback.text) return cfFallback;
  }

  return { error: lastErr };
}

/* ============================================================
   10) بناء السياق
   ============================================================ */

function buildContextContents(messages, extraContext) {
  const older = messages.length > 16 ? messages.slice(0, -16) : [];
  let olderSummary = '';
  if (older.length) {
    olderSummary = '\n[ملخص الرسائل الأقدم]:\n' + older.slice(-12).map(m => {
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
    if (m.imageBase64 && m.imageMime) {
      parts.push({ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } });
    }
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
        text: `Conversation history:\n${ctxLines}\n\nLatest user request: "${userText}"\n\nTask: Write ONE vivid, ultra-detailed, pure English image generation prompt (2-3 sentences, NO Arabic characters).\nInclude realistic lighting, textures, camera framing, and high-detail visual descriptors.`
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

/* ============================================================
   11) مسارات الدردشة
   ============================================================ */

function buildSystemPrompt(system, olderSummary) {
  const today = new Date().toISOString().slice(0, 10);
  const defaultSys = 'أنت APEX AI، مساعد ذكاء اصطناعي متقدم وعملي تساعد في الإجابة عن جميع الأسئلة العامة، الأخبار الحديثة، تحليل المشاريع، مراجعة الأكواد، البيانات، وتحليل الصور والملفات بدقة واحترافية.';
  const baseRules = `\nالتاريخ الحالي لليوم هو: ${today}.
أسلوب الرد:
- اقرأ جميع الرسائل السابقة والتزم بسياقها.
- ادخل في الإجابة مباشرة دون ترحيب.
- اعتمد على التاريخ الحالي والمعلومات المحدثة.
- نظّم الإجابات الطويلة بعناوين ونقاط.
- التزم بسياسات الأمان.
- إذا طلب المستخدم صورة، ارد فقط في سطر واحد: GENERATE_IMAGE: <pure English visual prompt only>
- إذا طلب مخططاً، أضف آخر سطر: CHART_JSON: {"type":"bar","labels":["ع1","ع2"],"label":"القيمة","data":[10,20]}`;
  const ownerRule = adminState.extraRule ? ('\nتعليمات المالك الإضافية: ' + adminState.extraRule) : '';
  return (system ? (defaultSys + '\n' + system) : defaultSys) + olderSummary + baseRules + ownerRule;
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
  if (messages.length > 40) {
    return res.status(400).json({ error: 'عدد الرسائل كبير جداً.' });
  }

  const lastUser = messages[messages.length - 1];
  const userText = (lastUser?.text || '').trim().slice(0, 8000);
  if (lastUser && isUnsafePrompt(userText)) {
    return res.json({ text: 'عذراً، هذا الطلب يخالف سياسات الأمان ولا يمكن تنفيذه.' });
  }

  // كشف طلب الصور
  const prevModelMsg = messages.slice(0, -1).reverse().find(m => m.role === 'model');
  const prevWasImage = Boolean(prevModelMsg && (prevModelMsg.imageUrl || (prevModelMsg.text || '').includes('إليك الصورة')));
  const isImageVerb = /(ارسم|رسم|انش[ئء]\s*صور|صورة|صور[ةه]\s|اصنع\s*صور|صمم\s*صور|توليد\s*صور|draw\s|generate\s+an?\s+image)/i.test(userText);
  const isFollowUpImage = prevWasImage && /(سوي|اعمل|خليه|غير|بدل|ارسم|عدل|واقعي|جود[ةه]|صورة)/i.test(userText);

  if (isImageVerb || isFollowUpImage) {
    if (!adminState.allowImages) {
      return res.json({ text: 'ميزة توليد الصور متوقفة مؤقتاً من قِبل المالك.' });
    }
    adminState.stats.images += 1;
    const engPrompt = await buildImagePromptWithContext(key, messages, userText);
    if (isUnsafePrompt(engPrompt)) {
      return res.json({ text: 'عذراً، لا يمكن توليد هذه الصورة.' });
    }
    try {
      const url = await generateFreeServerImage(engPrompt);
      if (url) return res.json({ text: 'إليك الصورة:', imageUrl: url, imagePrompt: engPrompt });
    } catch (_) {}
    return res.json({ text: 'إليك الصورة:', imagePrompt: engPrompt });
  }

  // بحث ويب
  let extraContext = '';
  if (userText) {
    const urlMatch = userText.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const pageText = await fetchUrlText(urlMatch[0]);
      if (pageText) extraContext += `\n\n[محتوى الصفحة]:\n${pageText}`;
    } else {
      const needsLive = /(ابحث|أخبار|اخبار|اليوم|الآن|سعر|أسعار|نتيجة|مباراة|ترتيب|طقس|من هو|من هي|متى|2025|2026|news|price|weather|score|today|latest)/i.test(userText) && !userText.includes('```');
      if (needsLive) {
        const searchRes = await fetchWebSearch(userText.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim().slice(0, 200));
        if (searchRes) extraContext += `\n\n[معلومات محدثة]:\n- ${searchRes}`;
      }
    }
  }

  const { contents, recent, olderSummary } = buildContextContents(messages, extraContext);
  const sysText = buildSystemPrompt(system, olderSummary);

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const models = (mode === 'deep' || mode === 'multi') ? GEMINI_MODELS_DEEP : GEMINI_MODELS_FAST;
  let streamed = false;
  let streamFinished = false;

  for (const model of models) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify({
            contents,
            systemInstruction: { parts: [{ text: sysText }] },
            generationConfig: {
              temperature: mode === 'creative' ? 0.9 : 0.7,
              maxOutputTokens: 8192
            }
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

      const processLine = (rawLine) => {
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
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buf += dec.decode();
          break;
        }
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) processLine(line);
      }
      if (buf.trim()) {
        for (const rem of buf.split('\n')) processLine(rem);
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
          res.write(JSON.stringify({ chunk: 'توليد الصور متوقف مؤقتاً.' }) + '\n');
        } else {
          adminState.stats.images += 1;
          let engPrompt = headBuf.trim().replace(/^GENERATE(?:_IMAGE)?\s*[:\-]?\s*/i, '').trim();
          if (engPrompt.length < 8 || /[\u0600-\u06FF]/.test(engPrompt)) {
            engPrompt = engPrompt.replace(/[\u0600-\u06FF]+/g, '').trim() || 'cinematic detailed realistic photograph';
          }
          if (!isUnsafePrompt(engPrompt)) {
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

  const { messages, system, mode } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 40) {
    return res.status(400).json({ error: 'عدد الرسائل غير صالح.' });
  }

  const lastUser = messages[messages.length - 1];
  if (lastUser && isUnsafePrompt(lastUser.text)) {
    return res.json({ text: 'عذراً، هذا الطلب يخالف سياسات الأمان.' });
  }

  let extraContext = '';
  if (lastUser && lastUser.text) {
    const q = lastUser.text.trim().slice(0, 8000);
    const urlMatch = q.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const pageText = await fetchUrlText(urlMatch[0]);
      if (pageText) extraContext += `\n\n[محتوى الصفحة]:\n${pageText}`;
    } else {
      const isDraw = /(ارسم|رسم|انش[ئء]\s*صور|صورة|توليد\s*صور|draw\s|generate\s+an?\s+image)/i.test(q);
      const needsLive = !isDraw && /(ابحث|أخبار|اخبار|اليوم|الآن|سعر|أسعار|نتيجة|مباراة|ترتيب|طقس|2025|2026|news|price|weather|score|today|latest)/i.test(q) && !q.includes('```');
      if (needsLive) {
        const searchRes = await fetchWebSearch(q.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim().slice(0, 200));
        if (searchRes) extraContext += `\n\n[معلومات محدثة]:\n- ${searchRes}`;
      }
    }
  }

  const { contents, recent, olderSummary } = buildContextContents(messages, extraContext);
  const sysText = buildSystemPrompt(system, olderSummary);
  const enrichedMsgs = recent.map((m, i) => i === recent.length - 1 ? { ...m, text: (m.text || '') + extraContext } : m);

  const out = await callGemini(key, contents, sysText, mode, enrichedMsgs);
  if (out.error) return res.status(500).json({ error: out.error });

  const reply = out.text.trim();
  const userText = (lastUser.text || '').trim();
  const isImgCmd = /^GENERATE(?:_IMAGE)?\b/i.test(reply) || /^(ارسم|رسم |انش[ئء]\s*صور|صورة\s|اصنع\s*صور|صمم\s*صور|تخيل\s*صور)/i.test(userText);

  if (isImgCmd) {
    if (!adminState.allowImages) {
      return res.json({ text: 'ميزة توليد الصور متوقفة مؤقتاً.' });
    }
    adminState.stats.images += 1;
    let engPrompt = reply.replace(/^GENERATE(?:_IMAGE)?\s*[:\-]?\s*/i, '').trim();
    if (engPrompt.length < 8 || /[\u0600-\u06FF]/.test(engPrompt)) {
      engPrompt = await buildImagePromptWithContext(key, messages, userText);
    }
    if (isUnsafePrompt(engPrompt)) {
      return res.json({ text: 'عذراً، لا يمكن توليد هذه الصورة.' });
    }
    try {
      const url = await generateFreeServerImage(engPrompt);
      if (url) return res.json({ text: 'إليك الصورة:', imageUrl: url, imagePrompt: engPrompt });
    } catch (_) {}
    return res.json({ text: 'إليك الصورة:', imagePrompt: engPrompt });
  }

  adminState.stats.messages += 1;
  res.json({ text: reply });
});

/* ============================================================
   12) البلاغات
   ============================================================ */

app.post('/api/report', (req, res) => {
  const { reason, details, snippet } = req.body || {};
  const entry = {
    time: new Date().toISOString(),
    reason: safeString(reason, 100) || 'unspecified',
    details: safeString(details, 300),
    snippet: safeString(snippet, 200)
  };
  adminState.reports.unshift(entry);
  if (adminState.reports.length > 100) adminState.reports.length = 100;
  res.json({ ok: true, message: 'تم استلام البلاغ.' });
});

/* ============================================================
   13) صفحات ثابتة وأصول (manifest, sw, privacy, icons)
   ============================================================ */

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

app.get('/icon.svg', (_, res) => {
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#030407"/><circle cx="256" cy="256" r="200" fill="#38bdf8" fill-opacity="0.15"/><path d="M350 112 A156 156 0 1 0 398 342 A128 128 0 1 1 350 112 Z" fill="#cbd5e1"/><circle cx="268" cy="256" r="102" fill="#030407" stroke="#38bdf8" stroke-width="3" stroke-opacity="0.45"/></svg>`);
});
app.get('/icon-512.png', (_, res) => {
  const custom = path.join(__dirname, 'public', 'apex-logo-512.png');
  if (fs.existsSync(custom)) return res.sendFile(custom);
  res.type('image/png').send(ICON_512);
});
app.get('/icon-192.png', (_, res) => {
  const custom = path.join(__dirname, 'public', 'apex-logo-512.png');
  if (fs.existsSync(custom)) return res.sendFile(custom);
  res.type('image/png').send(ICON_192);
});

app.get('/manifest.json', (_, res) => {
  res.json({
    id: '/',
    name: 'APEX AI',
    short_name: 'APEX AI',
    description: 'مساعد ذكاء اصطناعي متقدم',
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
const CACHE_NAME = 'apex-ai-v2';
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || e.request.url.includes('/api/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
`);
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

app.get('/privacy', (_, res) => {
  res.type('text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>سياسة الخصوصية - APEX AI</title>
<style>body{margin:0;background:#000;color:#f3f4f6;font-family:system-ui,sans-serif;line-height:1.85;padding:24px 16px}.box{max-width:780px;margin:0 auto;background:#0d0c0f;border:1px solid rgba(239,68,68,0.22);border-radius:20px;padding:26px}h1{color:#f87171}h2{color:#fff;border-right:3px solid #dc2626;padding-right:10px;margin-top:22px}p,li{color:#d1d5db}.back{display:inline-block;margin-top:20px;padding:10px 18px;background:#dc2626;border-radius:12px;color:#fff;font-weight:700;text-decoration:none}</style>
</head><body><div class="box"><h1>سياسة الخصوصية لتطبيق APEX AI</h1>
<p>نحن نحترم خصوصيتك ونلتزم بحماية بياناتك الشخصية عند استخدام تطبيق <strong>APEX AI</strong>.</p>
<h2>1. تسجيل الدخول عبر Google</h2><ul><li>نطلب فقط <code>openid</code>، <code>email</code>، <code>profile</code> للحصول على الاسم والبريد والصورة.</li><li>لا نصل إلى كلمة مرورك، رسائلك، أو ملفاتك.</li></ul>
<h2>2. البيانات أثناء المحادثة</h2><ul><li>النصوص والصور تُمرَّر مؤقتاً إلى مزودي AI (Google Gemini وCloudflare) لتوليد الرد فقط.</li><li>سجل المحادثات يُحفظ محلياً في متصفحك (localStorage).</li></ul>
<h2>3. الأمان</h2><ul><li>لا نبيع أو نشارك بياناتك مع جهات إعلانية.</li></ul>
<h2>4. حقوقك</h2><p>يمكنك مسح محادثاتك من داخل التطبيق أو تسجيل الخروج في أي وقت.</p>
<h2>5. التواصل</h2><p>لأي استفسار: <strong>iyedxsonic1@gmail.com</strong></p>
<a class="back" href="/">العودة إلى APEX AI</a></div></body></html>`);
});

/* ============================================================
   14) لوحة المالك (صفحة /admin)
   ============================================================ */

app.get('/admin', (_, res) => {
  // صفحة بسيطة - تعتمد على JWT cookie
  res.type('text/html; charset=utf-8').send(`<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>APEX Console</title>
<style>*{box-sizing:border-box;margin:0;padding:0;font-family:system-ui,sans-serif}body{background:#030407;color:#f8fafc;min-height:100dvh;padding:20px}.wrap{max-width:880px;margin:0 auto;display:flex;flex-direction:column;gap:14px}.card{background:rgba(11,14,22,0.86);border:1px solid rgba(255,255,255,0.10);border-radius:20px;padding:18px}.topbar{display:flex;justify-content:space-between;align-items:center;gap:10px}.brand-title{font-size:1.1rem;font-weight:900;color:#38bdf8}.btn{background:linear-gradient(135deg,#38bdf8,#818cf8);color:#030407;border:none;border-radius:12px;padding:10px 16px;font-weight:800;cursor:pointer}.btn.sec{background:#1e2433;color:#fff;padding:7px 12px;font-size:0.8rem}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.stat{background:#0d1119;border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:16px;text-align:center}.stat b{font-size:1.6rem;color:#fff;display:block}.stat span{font-size:0.75rem;color:#94a3b8}.row{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#0d1119;border:1px solid rgba(255,255,255,0.08);border-radius:12px;margin-bottom:8px}.hidden{display:none}.inp{width:100%;background:#030407;border:1px solid rgba(255,255,255,0.12);color:#fff;border-radius:10px;padding:10px;font-size:0.9rem;margin-bottom:8px}.hint{color:#94a3b8;font-size:0.85rem;line-height:1.7}</style>
</head><body><div class="wrap">
<div class="card topbar"><span class="brand-title">APEX Console v2</span><a class="btn" href="/">فتح التطبيق</a></div>
<div class="card" id="loginBox"><h3 style="margin-bottom:10px">تسجيل الدخول مطلوب</h3><p class="hint">سجّل دخولك بـ Google من التطبيق الرئيسي أولاً، ثم عد إلى هذه الصفحة. سيتم التحقق تلقائياً من صلاحيتك كمالك.</p></div>
<div id="panel" class="hidden">
  <div class="card"><div class="grid">
    <div class="stat"><b id="stMsgs">0</b><span>الرسائل</span></div>
    <div class="stat"><b id="stImgs">0</b><span>الصور</span></div>
    <div class="stat"><b id="stUsers">0</b><span>المستخدمون</span></div>
  </div></div>
  <div class="card"><h3 style="margin-bottom:10px">الإعدادات</h3>
    <label class="row"><span>وضع الصيانة</span><input type="checkbox" id="cMaint"></label>
    <input class="inp" id="cMaintMsg" placeholder="رسالة الصيانة">
    <label class="row"><span>توليد الصور</span><input type="checkbox" id="cImgs"></label>
    <label class="row"><span>الدخول كزائر</span><input type="checkbox" id="cGuest"></label>
    <input class="inp" id="cBanner" placeholder="شريط إعلان">
    <input class="inp" id="cRule" placeholder="تعليمات إضافية للذكاء الاصطناعي">
    <button class="btn" id="saveBtn" style="width:100%;margin-top:6px">حفظ</button>
  </div>
  <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3>المستخدمون</h3><button class="btn sec" id="clrUsers">مسح</button></div><div id="usersBox"></div></div>
  <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3>البلاغات</h3><button class="btn sec" id="clrReps">مسح</button></div><div id="repsBox"></div></div>
</div>
</div>
<script>
async function load(){
  const r = await fetch('/api/admin/data', { credentials: 'same-origin' });
  if (!r.ok) { document.getElementById('loginBox').classList.remove('hidden'); document.getElementById('panel').classList.add('hidden'); return; }
  const d = await r.json();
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
  document.getElementById('usersBox').innerHTML = d.users.slice(0,20).map(u => '<div class="row"><span>'+(u.name||'زائر')+'</span><span style="color:#94a3b8;font-size:0.8rem">'+(u.email||'')+'</span></div>').join('') || '<p class="hint">لا يوجد.</p>';
  document.getElementById('repsBox').innerHTML = d.reports.slice(0,20).map(rp => '<div class="row"><span>'+rp.reason+'</span><span style="color:#94a3b8;font-size:0.8rem">'+(rp.details||rp.snippet||'')+'</span></div>').join('') || '<p class="hint">لا يوجد.</p>';
}
document.getElementById('saveBtn').onclick = async () => {
  await fetch('/api/admin/settings', { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body: JSON.stringify({
    maintenance: document.getElementById('cMaint').checked,
    maintenanceMsg: document.getElementById('cMaintMsg').value,
    allowImages: document.getElementById('cImgs').checked,
    allowGuest: document.getElementById('cGuest').checked,
    banner: document.getElementById('cBanner').value,
    extraRule: document.getElementById('cRule').value
  })});
  load();
};
document.getElementById('clrUsers').onclick = async () => { await fetch('/api/admin/clear',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({target:'users'})}); load(); };
document.getElementById('clrReps').onclick = async () => { await fetch('/api/admin/clear',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({target:'reports'})}); load(); };
load();
</script>
</body></html>`);
});

/* ============================================================
   15) Fallback والتشغيل
   ============================================================ */

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`APEX AI v2.0 running on port ${PORT}`);
  console.log(`NODE_ENV=${NODE_ENV}`);
  console.log(`Owner emails: ${ADMIN_EMAILS.join(', ')}`);
  if (!process.env.JWT_SECRET) console.warn('[WARN] JWT_SECRET غير مضبوط!');
  if (!process.env.GEMINI_API_KEY) console.warn('[WARN] GEMINI_API_KEY غير مضبوط!');
});