const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

async function callGemini(apiKey, contents, systemInstruction) {
  const models = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-2.5-flash'];
  let lastError = 'تعذر الاتصال بخدمة الذكاء الاصطناعي.';

  for (const model of models) {
    try {
      const body = {
        contents,
        generationConfig: { temperature: 0.8 }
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

async function generateImageWithHorde(prompt) {
  const submitRes = await fetch('https://stablehorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': '0000000000'
    },
    body: JSON.stringify({
      prompt,
      params: {
        width: 512,
        height: 512,
        steps: 22,
        n: 1
      },
      nsfw: false,
      censor_nsfw: true
    })
  });

  const submitData = await submitRes.json();
  if (!submitRes.ok || !submitData.id) {
    throw new Error(submitData.message || 'تعذر بدء توليد الصورة.');
  }

  const id = submitData.id;
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const statusRes = await fetch(`https://stablehorde.net/api/v2/generate/status/${id}`);
    const statusData = await statusRes.json();
    if (statusData.done && statusData.generations && statusData.generations[0]) {
      const img = statusData.generations[0].img;
      return img.startsWith('http') ? img : `data:image/webp;base64,${img}`;
    }
    if (statusData.faulted) {
      throw new Error('فشل توليد الصورة، حاول بوصف آخر.');
    }
  }
  throw new Error('استغرق توليد الصورة وقتاً طويلاً، حاول مجدداً.');
}

app.post('/api/chat', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير موجود في إعدادات Render.' });
  }

  const { mode, messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const lastMsg = messages[messages.length - 1];

  if (mode === 'image') {
    const rawIdea = lastMsg.text || '';
    if (!rawIdea.trim()) {
      return res.status(400).json({ error: 'اكتب وصف الصورة التي تريدها.' });
    }

    const trans = await callGemini(apiKey, [{
      role: 'user',
      parts: [{ text: `Translate and enhance this image request into a clean, detailed English prompt (max 35 words). Request: "${rawIdea}". Return ONLY the English prompt.` }]
    }]);
    const engPrompt = trans.text ? trans.text.trim() : rawIdea;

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
          return res.json({ imageUrl: `data:${mime};base64,${imgPart.inlineData.data}`, text: `تم تصميم الصورة: ${rawIdea}` });
        }
      } catch (_) {}
    }

    try {
      const hordeUrl = await generateImageWithHorde(engPrompt);
      return res.json({ imageUrl: hordeUrl, text: `تم تصميم الصورة: ${rawIdea}` });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  let sysPrompt = 'أنت IYED AI، مساعد ذكي سريع، دقيق، وودود يتحدث العربية بطلاقة. تجيب بوضوح واختصار مفيد، وتنظم إجاباتك بنقاط وأكواد واضحة عند الحاجة.';
  if (mode === 'prompt') {
    sysPrompt = 'أنت IYED AI في وضع هندسة الأوامر. حوّل أي جملة يكتبها المستخدم إلى Prompt احترافي متكامل وجاهز للنسخ، مع ذكر الدور والسياق والمخرجات المطلوبة، ثم أضف سطراً يوضح ما يمكن تعديله.';
  } else if (mode === 'creators') {
    sysPrompt = 'أنت IYED AI في وضع اكتشاف صناع المحتوى. عندما يذكر المستخدم مجالاً، اعرض له أفضل 6 صناع محتوى حقيقيين ومعروفين في هذا المجال (3 عرب و3 عالميين) مع ذكر المنصة الرئيسية وسبب تميز كل واحد في سطر واحد.';
  }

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

  const result = await callGemini(apiKey, contents, sysPrompt);
  if (result.error) return res.status(500).json({ error: result.error });
  res.json({ text: result.text });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`IYED AI running on port ${PORT}`);
});
