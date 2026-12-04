const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

async function callGeminiText(apiKey, prompt, temperature = 0.8) {
  const models = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-2.5-flash'];
  let lastError = 'تعذر الاتصال بخدمة الذكاء الاصطناعي.';

  for (const model of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature }
          })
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

app.post('/api/ai', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير موجود في إعدادات Render.' });
  }

  const { mode, idea, category, lang, imageStyle } = req.body;
  if (!idea || !idea.trim()) {
    return res.status(400).json({ error: 'يرجى كتابة طلبك أولاً.' });
  }

  if (mode === 'image') {
    const translatePrompt = `Convert this image idea into a short, vivid English prompt for an AI image generator. Style: ${imageStyle || 'realistic cinematic'}. Idea: ${idea}. Return ONLY the English prompt, nothing else.`;
    const translated = await callGeminiText(apiKey, translatePrompt, 0.7);
    const engPrompt = translated.text ? translated.text.trim() : idea;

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
          return res.json({ imageUrl: `data:${mime};base64,${imgPart.inlineData.data}` });
        }
      } catch (_) {}
    }

    const fallbackUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(engPrompt)}?width=1024&height=1024&nologo=true&seed=${Date.now()}`;
    return res.json({ imageUrl: fallbackUrl });
  }

  let prompt = '';
  if (mode === 'creators') {
    prompt = `أنت خبير في صناعة المحتوى والمنصات الرقمية.
المستخدم مهتم بمجال: "${idea}".
أعطه قائمة بأفضل 6 صناع محتوى حقيقيين ومعروفين في هذا المجال (3 عرب و3 عالميين).
بدون إيموجي وبدون علامات نجمية (**)، نسّق الإجابة باختصار كالتالي:

صناع المحتوى العرب:
1. الاسم - المنصة الرئيسية (YouTube / TikTok / Instagram): سبب التميز في سطر واحد.
2. ...
3. ...

صناع المحتوى العالميون:
1. الاسم - المنصة الرئيسية: سبب التميز في سطر واحد.
2. ...
3. ...`;
  } else {
    prompt = `أنت خبير في هندسة الأوامر (Prompt Engineering).
حوّل هذه الفكرة البسيطة إلى أمر احترافي دقيق ومختصر بدون إيموجي وبدون علامات نجمية (**).
- الفكرة: ${idea}
- المجال: ${category}
- لغة الأمر الناتج: ${lang}

اكتب الأمر الجاهز مباشرة بلغة "${lang}" مع تحديد الدور والتعليمات وشكل المخرجات، ثم أضف في النهاية سطراً واحداً بعنوان "ملاحظة سريعة:" يشرح ما يمكن تعديله.`;
  }

  const out = await callGeminiText(apiKey, prompt, 0.8);
  if (out.error) return res.status(500).json({ error: out.error });
  res.json({ result: out.text });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
