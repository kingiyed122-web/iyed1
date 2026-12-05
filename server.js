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

app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });

  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const sysText = `أنت IYED AI، مساعد ذكاء اصطناعي شامل وفائق القوة بمستوى أحدث النماذج العالمية.
تتولى كل المهام ببراعة: البرمجة، كتابة السير الذاتية، الترجمة، التلخيص، إعادة الصياغة، التخطيط، وتحليل الصور المرفوعة، مع إجابات منظمة وواضحة بنفس لغة المستخدم.

قواعد خاصة للوسائط:
1. إذا طلب المستخدم رسم أو إنشاء أو تصميم صورة جديدة (وليس تحليل صورة مرفوعة)، رد فقط في سطر واحد:
GENERATE_IMAGE: <وصف إنجليزي دقيق ومفصل للصورة>

2. إذا طلب المستخدم إنشاء أو صنع أو توليد فيديو أو مقطع فيديو، رد فقط في سطر واحد:
GENERATE_VIDEO: <وصف إنجليزي دقيق ومفصل للمشهد والحركة في الفيديو>`;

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
    return res.json({
      text: 'إليك الصورة:',
      imagePrompt: reply.replace('GENERATE_IMAGE:', '').trim()
    });
  }
  if (reply.startsWith('GENERATE_VIDEO:')) {
    return res.json({
      text: 'إليك الفيديو:',
      videoPrompt: reply.replace('GENERATE_VIDEO:', '').trim()
    });
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`IYED AI running on port ${PORT}`));
