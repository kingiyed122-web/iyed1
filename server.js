const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.post('/api/ai', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في إعدادات Render.' });
  }

  const { mode, idea, category, lang, level, goalTime } = req.body;
  if (!idea || !idea.trim()) {
    return res.status(400).json({ error: 'يرجى كتابة فكرتك أولاً!' });
  }

  let prompt = '';
  if (mode === 'blueprint') {
    prompt = `أنت مستشار استراتيجي ومخطط مشاريع عبقري.
المستخدم يريد خطة عملية سريعة وواضحة لتحقيق الهدف التالي:
- الهدف أو المشروع: ${idea}
- المدة أو الإطار الزمني: ${goalTime || 'مرن'}
- مستوى التفصيل: ${level || 'احترافي متوازن'}

اكتب له خطة تنفيذية ملهِمة وواقعية باللغة العربية وبدون رموز نجمية (**) كالتالي:
🎯 الهدف النهائي بوضوح:
[جملة واحدة تلخص النتيجة]

🔥 أول 3 خطوات تبدأ بها اليوم (خلال 24 ساعة):
1. ...
2. ...
3. ...

🗺️ خارطة الطريق الكاملة:
- المرحلة 1: ...
- المرحلة 2: ...
- المرحلة 3: ...

⚠️ فخ شائع تجنبه تماماً:
[نصيحة ذهبية واحدة مختصرة]`;
  } else {
    prompt = `أنت خبير عالمي في هندسة الأوامر (Prompt Engineering) لجميع نماذج الذكاء الاصطناعي.
المستخدم لديه فكرة بسيطة ويريد تحويلها إلى أمر (Prompt) أسطوري احترافي.

تفاصيل الطلب:
- الفكرة: ${idea}
- المجال المستهدف: ${category}
- لغة الأمر المطلوب إخراجه: ${lang}
- مستوى التفصيل: ${level}

المطلوب منك بدون استخدام رموز نجمية (**):
1. أعد صياغة الفكرة إلى أمر احترافي متكامل يتضمن الدور (Role)، السياق، التعليمات الدقيقة، وشكل المخرجات (وإن كان للصور فأضف الإضاءة والزاوية والجودة).
2. اجعل نص الأمر بلغة "${lang}".
3. نسّق الرد كالتالي:

⚡ الأمر الأسطوري الجاهز:
[ضع الأمر الكامل هنا جاهزاً للنسخ]

💎 لماذا هذا الأمر قوي؟
- [نقطتان سريعتان بالعربية توضحان قوة الأمر وكيفية تعديل المتغيرات إن وجدت].`;
  }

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
            generationConfig: { temperature: 0.85 }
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
