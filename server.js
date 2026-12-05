const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (_, res) => res.json({ ok: true }));

async function callGemini(key, contents, sysText) {
  let lastErr = 'تعذر الاتصال بالذكاء الاصطناعي.';
  for (const model of ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']) {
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
      if (response.ok && text) return { text };
      lastErr = data?.error?.message || lastErr;
    } catch (e) {
      lastErr = e.message;
    }
  }
  return { error: lastErr };
}

async function generateImage(key, engPrompt) {
  for (const m of ['gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image']) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ parts: [{ text: engPrompt }] }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
          }),
          signal: AbortSignal.timeout(15000)
        }
      );
      const d = await r.json();
      const p = d?.candidates?.[0]?.content?.parts?.find(x => x.inlineData && x.inlineData.data);
      if (r.ok && p) return `data:${p.inlineData.mimeType || 'image/png'};base64,${p.inlineData.data}`;
    } catch (_) {}
  }

  const s = await fetch('https://stablehorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': '0000000000' },
    body: JSON.stringify({
      prompt: `${engPrompt}, highly detailed, sharp focus, cinematic lighting`,
      params: { width: 512, height: 512, steps: 16, cfg_scale: 7.5, karras: true, n: 1 },
      r2: true,
      nsfw: false,
      censor_nsfw: true
    }),
    signal: AbortSignal.timeout(10000)
  });
  const sd = await s.json();
  if (!s.ok || !sd.id) throw new Error(sd.message || 'تعذر بدء توليد الصورة.');

  for (let i = 0; i < 16; i++) {
    await new Promise(r => setTimeout(r, 1500));
    const stRes = await fetch(`https://stablehorde.net/api/v2/generate/status/${sd.id}`);
    const st = await stRes.json();
    if (st.done && st.generations && st.generations[0]) {
      const img = st.generations[0].img;
      return img.startsWith('http') ? img : `data:image/webp;base64,${img}`;
    }
    if (st.faulted) throw new Error('تعذر توليد هذه الصورة، جرب وصفاً مختلفاً.');
  }
  throw new Error('خادم الصور مزدحم حالياً، أعد المحاولة بعد لحظات.');
}

app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });

  const { messages, system } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const sysText = system || `أنت IYED AI، مساعد ذكاء اصطناعي فائق الذكاء والدقة بمستوى أحدث النماذج العالمية.
تقدّم إجابات عميقة، منظمة، وعملية في البرمجة، العلوم، الأعمال، الكتابة، وتحليل الصور المرفوعة، مع الحفاظ على الوضوح والاختصار المفيد.
قاعدة توليد الصور: إذا طلب المستخدم رسم أو إنشاء أو تصميم أو توليد صورة جديدة (وليس تحليل صورة مرفوعة)، رد فقط في سطر واحد بهذه الصيغة:
GENERATE_IMAGE: <وصف إنجليزي دقيق ومفصل للصورة المطلوبة>`;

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

  const out = await callGemini(key, contents, sysText);
  if (out.error) return res.status(500).json({ error: out.error });

  const reply = out.text.trim();
  if (reply.startsWith('GENERATE_IMAGE:')) {
    try {
      const imageUrl = await generateImage(key, reply.replace('GENERATE_IMAGE:', '').trim());
      return res.json({ text: 'إليك الصورة:', imageUrl });
    } catch (e) {
      return res.json({ text: e.message });
    }
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`IYED AI running on port ${PORT}`));
