const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.post('/api/engineer', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في إعدادات Render.' });
  }

  const { idea, category, lang, level } = req.body;
  if (!idea || !idea.trim()) {
    return res.status(400).json({ error: 'يرجى كتابة فكرتك أولاً.' });
  }

  const prompt = `أنت خبير عالمي في هندسة الأوامر (Prompt Engineering) لجميع نماذج الذكاء الاصطناعي.
المستخدم لديه فكرة بسيطة ويريد تحويلها إلى أمر (Prompt) احترافي خارق.

تفاصيل الطلب:
- الفكرة: ${idea}
- المجال المستهدف: ${category}
- لغة الأمر المطلوب إخراجه: ${lang}
- مستوى التفصيل: ${level}

المطلوب منك:
1. أعد صياغة الفكرة إلى أمر احترافي متكامل يتضمن: الدور (Role)، السياق، التعليمات الدقيقة، وشكل المخرجات المطلوب. (إذا كان المجال توليد صور، أضف تفاصيل الإضاءة، الزاوية، الجودة، والأسلوب الفني).
2. التزم أن يكون نص الأمر نفسه بلغة "${lang}" التي اختارها المستخدم.
3. نسّق إجابتك بوضوح بدون استخدام علامات النجمة (**) كالتالي:

⚡ الأمر الاحترافي الجاهز:
[ضع هنا الأمر الكامل جاهزاً للنسخ مباشرة]

🎯 نقاط القوة في هذا الأمر:
- [اشرح باختصار شديد في نقطتين باللغة العربية لماذا سيعطي هذا الأمر نتيجة ممتازة، وما الذي يمكن للمستخدم تعديله داخل الأقواس إن وُجدت].`;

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
            generationConfig: { temperature: 0.8 }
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
