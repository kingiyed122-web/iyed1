'use strict';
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
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PROD = NODE_ENV === 'production';

// الحماية: مفتاح التوقيع
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'iyedxsonic1@gmail.com').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

function isOwnerEmail(email) {
  return ADMIN_EMAILS.includes(String(email || '').toLowerCase().trim());
}

const adminState = {
  maintenance: false, maintenanceMsg: 'التطبيق في صيانة سريعة الآن.',
  allowImages: true, allowGuest: true, banner: '', extraRule: '',
  stats: { messages: 0, images: 0 }, users: [], reports: []
};

// الأمان
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

const limiter = rateLimit({ windowMs: 60 * 1000, max: 60 });
const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 });
app.use('/api/', limiter);
app.use('/api/chat', chatLimiter);
app.use('/api/chat-stream', chatLimiter);
app.use(express.static(path.join(__dirname, 'public')));

function signToken(email, isOwner) {
  return jwt.sign({ email, isOwner }, JWT_SECRET, { expiresIn: '7d', issuer: 'apex-ai' });
}

function requireOwner(req, res, next) {
  const token = req.cookies?.apex_token;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET, { issuer: 'apex-ai' });
      if (payload.isOwner) { req.ownerEmail = payload.email; return next(); }
    } catch (_) {}
  }
  const manualKey = process.env.ADMIN_KEY;
  if (manualKey && req.headers['x-admin-key']) {
    const a = Buffer.from(req.headers['x-admin-key']);
    const b = Buffer.from(manualKey);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) { req.ownerEmail = 'manual'; return next(); }
  }
  return res.status(401).json({ error: 'غير مصرح.' });
}

// API الأساسية
app.get('/api/ping', (_, res) => res.json({ ok: true }));
app.get('/api/app-config', (_, res) => res.json({ maintenance: adminState.maintenance, allowImages: adminState.allowImages, allowGuest: adminState.allowGuest }));
app.get('/api/auth-config', (_, res) => res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' }));

app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ error: 'رمز مفقود' });
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('invalid');
    const info = await r.json();
    if (!info.email) throw new Error('no_email');
    
    const owner = isOwnerEmail(info.email);
    const token = signToken(info.email, owner);
    res.cookie('apex_token', token, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 604800000 });
    return res.json({ name: info.name || info.email.split('@')[0], email: info.email, picture: info.picture || '', isOwner: owner });
  } catch (e) { return res.status(401).json({ error: 'فشل التحقق من Google' }); }
});

app.post('/api/logout', (req, res) => { res.clearCookie('apex_token'); res.json({ ok: true }); });

// لوحة المالك
app.get('/api/admin/data', requireOwner, (_, res) => res.json({ settings: adminState, stats: adminState.stats, users: adminState.users, reports: adminState.reports }));
app.post('/api/admin/settings', requireOwner, (req, res) => {
  const b = req.body || {};
  if (typeof b.maintenance === 'boolean') adminState.maintenance = b.maintenance;
  if (typeof b.allowImages === 'boolean') adminState.allowImages = b.allowImages;
  if (typeof b.extraRule === 'string') adminState.extraRule = b.extraRule;
  res.json({ ok: true });
});

// توليد الصور
async function generateFreeServerImage(prompt) {
  try {
    const r = await fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?model=flux&width=1024&height=1024&nologo=true`, { signal: AbortSignal.timeout(20000) });
    if (r.ok) return `data:image/jpeg;base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`;
  } catch (_) {}
  return null;
}

// Gemini (النماذج الحقيقية)
const GEMINI_MODELS = ['gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.0-flash-exp'];

async function callGemini(key, contents, sysText) {
  for (const model of GEMINI_MODELS) {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents, systemInstruction: { parts: [{ text: sysText }] }, generationConfig: { temperature: 0.7, maxOutputTokens: 4096 } }),
        signal: AbortSignal.timeout(30000)
      });
      const data = await response.json();
      if (response.ok && data?.candidates?.[0]?.content?.parts?.[0]?.text) return { text: data.candidates[0].content.parts[0].text };
    } catch (_) {}
  }
  return { error: 'الخادم مزدحم، حاول لاحقاً' };
}

// الدردشة
app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح API مفقود' });
  if (adminState.maintenance) return res.status(503).json({ error: 'التطبيق في صيانة' });

  const { messages } = req.body || {};
  if (!messages || messages.length === 0) return res.status(400).json({ error: 'لا توجد رسائل' });

  const lastUser = messages[messages.length - 1].text;
  if (/(ارسم|صورة|تخيل)/i.test(lastUser)) {
    if (!adminState.allowImages) return res.json({ text: 'توليد الصور متوقف حالياً' });
    adminState.stats.images++;
    const img = await generateFreeServerImage(lastUser.replace(/[\u0600-\u06FF]/g, '').trim() || 'futuristic city');
    return res.json({ text: 'إليك الصورة:', imageUrl: img || null });
  }

  const contents = messages.slice(-10).map(m => ({ role: m.role === 'model' ? 'model' : 'user', parts: [{ text: m.text }] }));
  const sysText = `أنت APEX AI، مساعد ذكاء اصطناعي متقدم ومبرمج خبير. أسلوبك مرح، ودود جداً، وتتحدث بأسلوب الشباب العربي المثقف. تجيب بدقة متناهية. إذا ألقى المستخدم التحية، رد بترحيب حار واسأله عن يومه. ${adminState.extraRule ? 'تعليمات إضافية: ' + adminState.extraRule : ''}`;

  const out = await callGemini(key, contents, sysText);
  if (out.error) return res.status(500).json({ error: out.error });
  
  adminState.stats.messages++;
  res.json({ text: out.text });
});

// Fallback والتشغيل
app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`APEX AI v3.0 running on ${PORT}`));