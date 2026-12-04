const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

async function callGemini(apiKey, contents, systemInstruction) {
  const models = ['gemini-3.8-flash', 'gemini-2.5-flash'];
  let lastError = 'تعذر الاتصال بخدمة الذكاء الاصطناعي.';

  for (const model of models) {
    try {
      const body = {
        contents,
        generationConfig: { temperature: 0.75 }
      };
      if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] };
      }

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(body)
        }
      );

      const data = await response.json();
      if (response.ok) {
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return { text };
      }
      lastError = data?.error?.message || lastError;
    } catch (err) {
      lastError = err.message;
    }
  }
  return { error: lastError };
}

async function generateImageFast(apiKey, engPrompt) {
  const imageModels = ['gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'];
  for (const model of imageModels) {
    try {
      const imgRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: engPrompt }] }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
          })
        }
      );
      const imgData = await imgRes.json();
      const parts = imgData?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
      if (imgRes.ok && imgPart) {
        const mime = imgPart.inlineData.mimeType || 'image/png';
        return `data:${mime};base64,${imgPart.inlineData.data}`;
      }
    } catch (_) {}
  }

  const submitRes = await fetch('https://stablehorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': '0000000000'
    },
    body: JSON.stringify({
      prompt: engPrompt,
      params: { width: 512, height: 512, steps: 15, n: 1 },
      nsfw: false,
      censor_nsfw: true
    })
  });

  const submitData = await submitRes.json();
  if (!submitRes.ok || !submitData.id) {
    throw new Error(submitData.message || 'تعذر بدء صناعة الصورة.');
  }

  const id = submitData.id;
  for (let i = 0; i < 14; i++) {
    await new Promise(r => setTimeout(r, 1800));
    const statusRes = await fetch(`https://stablehorde.net/api/v2/generate/status/${id}`);
    const statusData = await statusRes.json();
    if (statusData.done && statusData.generations && statusData.generations[0]) {
      const img = statusData.generations[0].img;
      return img.startsWith('http') ? img : `data:image/webp;base64,${img}`;
    }
    if (statusData.faulted) {
      throw new Error('تعذر توليد هذه الصورة، جرب وصفاً أبسط.');
    }
  }
  throw new Error('خادم الصور المجاني مزدحم حالياً، أعد المحاولة بعد لحظات.');
}

app.post('/api/chat', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير موجود في إعدادات Render.' });
  }

  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const sysPrompt = `أنت IYED AI، مساعد ذكاء اصطناعي متكامل، ذكي، وسريع جداً. تتصرف كمساعد شخصي خبير في كل المجالات: البرمجة، الكتابة، تحليل الصور المرفوعة، الشرح، التخطيط، الأفكار الإبداعية، والترجمة.
تحدث دائماً بوضوح وثقة وبنفس لغة المستخدم، ونظّم إجاباتك بنقاط وأكواد واضحة عند الحاجة.
قاعدة الصور: إذا طلب المستخدم صراحةً رسم أو إنشاء أو توليد صورة جديدة (وليس تحليل صورة مرفوعة)، رد فقط بهذه الصيغة في سطر واحد:
GENERATE_IMAGE: <وصف إنجليزي دقيق ومفصل للصورة المطلوبة>`;

  const contents = messages.slice(-12).map(m => {
    const parts = [];
    if (m.text && m.text.trim()) parts.push({ text: m.text });
    if (m.imageBase64 && m.imageMime) {
      parts.push({
        inlineData: {
          mimeType: m.imageMime,
          data: m.imageBase64
        }
      });
    }
    return {
      role: m.role === 'model' ? 'model' : 'user',
      parts: parts.length ? parts : [{ text: '...' }]
    };
  });

  const aiResult = await callGemini(apiKey, contents, sysPrompt);
  if (aiResult.error) return res.status(500).json({ error: aiResult.error });

  const reply = aiResult.text.trim();
  if (reply.startsWith('GENERATE_IMAGE:')) {
    const engPrompt = reply.replace('GENERATE_IMAGE:', '').trim();
    try {
      const imageUrl = await generateImageFast(apiKey, engPrompt);
      return res.json({ text: 'إليك الصورة التي طلبتها:', imageUrl });
    } catch (err) {
      return res.json({ text: err.message });
    }
  }

  res.json({ text: reply });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`IYED AI running on port ${PORT}`);
});
