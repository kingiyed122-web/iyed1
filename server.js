const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (_, res) => res.json({ ok: true }));

app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });
  }

  const { messages, system } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const sysText = system || 'أنت IYED AI، مساعد ذكي سريع ومباشر. أجب بوضوح واختصار مفيد، ونظّم الحلول في نقاط قصيرة أو أكواد جاهزة. حلّل الصور بدقة عند إرسالها وتحدث بنفس لغة المستخدم.';

  const contents = messages.slice(-14).map(m => {
    const parts = [];
    if (m.text && m.text.trim()) parts.push({ text: m.text });
    if (m.imageBase64 && m.imageMime) {
      parts.push({ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } });
    }
    return {
      role: m.role === 'model' ? 'model' : 'user',
      parts: parts.length ? parts : [{ text: '...' }]
    };
  });

  let lastErr = 'تعذر الاتصال بالذكاء الاصطناعي.';
  for (const model of ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen']) {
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
            generationConfig: { temperature: 0.7 }
          }),
          signal: AbortSignal.timeout(15000)
        }
      );
      const data = await response.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (response.ok && text) {
        return res.json({ text });
      }
      lastErr = data?.error?.message || lastErr;
    } catch (e) {
      lastErr = e.message;
    }
  }
  res.status(500).json({ error: lastErr });
});

app.get('*', (_, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => console.log(`IYED AI running on port ${PORT}`));
