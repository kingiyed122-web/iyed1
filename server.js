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

async function generateImageHF(hfToken, engPrompt) {
  if (!hfToken) {
    throw new Error('مفتاح HF_TOKEN غير مضاف في إعدادات Render.');
  }

  const models = [
    'black-forest-labs/FLUX.1-schnell',
    'stabilityai/stable-diffusion-xl-base-1.0'
  ];

  let lastErr = 'تعذر توليد الصورة.';
  for (const model of models) {
    try {
      const r = await fetch(
        `https://router.huggingface.co/hf-inference/models/${model}`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${hfToken}`,
            'Content-Type': 'application/json',
            'Accept': 'image/png'
          },
          body: JSON.stringify({ inputs: engPrompt }),
          signal: AbortSignal.timeout(25000)
        }
      );

      const contentType = r.headers.get('content-type') || '';
      if (r.ok && contentType.startsWith('image/')) {
        const buf = Buffer.from(await r.arrayBuffer());
        return `data:${contentType};base64,${buf.toString('base64')}`;
      }

      const errData = await r.json().catch(() => ({}));
      lastErr = errData.error || `خطأ (${r.status})`;
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(lastErr);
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
      const imageUrl = await generateImageHF(process.env.HF_TOKEN, reply.replace('GENERATE_IMAGE:', '').trim());
      return res.json({ text: 'إليك الصورة:', imageUrl });
    } catch (e) {
      return res.json({ text: e.message });
    }
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`IYED AI running on port ${PORT}`));
