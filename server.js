const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.post('/api/generate', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في إعدادات Render.' });
  }

  const { topic, platform, tone, duration } = req.body;
  if (!topic || !topic.trim()) {
    return res.status(400).json({ error: 'يرجى كتابة فكرة الفيديو أولاً.' });
  }

  const prompt = `أنت كاتب محتوى محترف متخصص في فيديوهات ${platform} الفيروسية.
اكتب خطة فيديو قصير باللغة العربية الواضحة والجذابة حول الفكرة التالية:
- الفكرة: ${topic}
- المنصة: ${platform}
- الأسلوب: ${tone}
- المدة: ${duration}

نسّق الإجابة بشكل منظم وبدون رموز نجمية (**) كالتالي:
🔥 3 هوكات نارية (اختر واحداً لأول 3 ثوانٍ):
1. ...
2. ...
3. ...

🎬 السكريبت الكامل:
- البداية (0-3 ثوانٍ): ...
- المحتوى الرئيسي: ...
- الخاتمة والدعوة للتفاعل (CTA): ...

🎥 نصيحة تصوير سريعة:
...

📝 الكابشن والهاشتاغات:
...`;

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
            generationConfig: { temperature: 0.9 }
          })
        }
      );

      const data = await response.json();
      if (response.ok) {
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return res.json({ result: text });
      }
      lastError = data?.error?.message || lastError;
    } catch (err) {
      lastError = err.message;
    }
  }

  res.status(500).json({ error: lastError });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
