const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (_, res) => res.json({ ok: true }));

async function fetchUrlText(url) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000)
    });
    const html = await r.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000);
  } catch (e) {
    return '';
  }
}

async function fetchWebSearch(query) {
  try {
    const q = encodeURIComponent(query);
    const r = await fetch(`https://html.duckduckgo.com/html/?q=${q}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000)
    });
    const html = await r.text();
    const snippets = [];
    const re = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) !== null && snippets.length < 5) {
      snippets.push(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    }
    if (snippets.length) return snippets.join('\n- ');
  } catch (_) {}
  return '';
}

async function callGemini(key, contents, sysText, mode) {
  const models = mode === 'deep'
    ? ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
    : ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'];

  let lastErr = 'تعذر الاتصال بالذكاء الاصطناعي.';
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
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
              generationConfig: { temperature: mode === 'creative' ? 0.9 : 0.7 }
            }),
            signal: AbortSignal.timeout(15000)
          }
        );
        const data = await response.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (response.ok && text) return { text };
        lastErr = data?.error?.message || lastErr;
        if (response.status === 503 || response.status === 429) {
          await new Promise(r => setTimeout(r, 700));
          continue;
        }
        break;
      } catch (e) {
        lastErr = e.message;
      }
    }
  }
  return { error: lastErr };
}

app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'مفتاح GEMINI_API_KEY غير مضاف في Render.' });

  const { messages, system, mode } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'أرسل رسالة أولاً.' });
  }

  const lastUser = messages[messages.length - 1];
  let extraContext = '';

  if (lastUser && lastUser.text) {
    const urlMatch = lastUser.text.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const pageText = await fetchUrlText(urlMatch[0]);
      if (pageText) {
        extraContext += `\n\n[محتوى الصفحة من الرابط ${urlMatch[0]}]:\n${pageText}`;
      }
    } else if (/^(ابحث في الويب عن:|بحث حي:)/i.test(lastUser.text.trim()) || /(أخبار اليوم|سعر |نتيجة مباراة|الطقس اليوم)/i.test(lastUser.text)) {
      const cleanQ = lastUser.text.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim();
      const searchRes = await fetchWebSearch(cleanQ);
      if (searchRes) {
        extraContext += `\n\n[نتائج البحث الحي من الإنترنت]:\n- ${searchRes}`;
      }
    }
  }

  const baseRules = `\nقواعد الوسائط الدقيقة:
1. إذا طلب المستخدم رسم أو إنشاء صورة جديدة (أو تعديل صورة مرفوعة بوصف جديد)، رد فقط في سطر واحد بهذه الصيغة:
GENERATE_IMAGE: <وصف إنجليزي دقيق ومفصل جداً يذكر كل العناصر المطلوبة بوضوح مثل: الأشياء في اليد، الأشخاص، المكان، الإضاءة>
2. إذا طلب المستخدم إنشاء أو صنع فيديو، رد فقط في سطر واحد:
GENERATE_VIDEO: <وصف إنجليزي دقيق للمشهد والحركة في الفيديو>`;

  const sysText = (system || 'أنت IYED AI، مساعد ذكاء اصطناعي شامل وسريع تساعد في البرمجة، الدراسة، الأعمال، الترجمة، تلخيص الروابط، وتحليل الصور والملفات المرفوعة بنفس لغة المستخدم.') + baseRules;

  const contents = messages.slice(-14).map((m, idx) => {
    const parts = [];
    const txt = (m.text || '') + (idx === messages.length - 1 ? extraContext : '');
    if (txt.trim()) parts.push({ text: txt });
    if (m.imageBase64 && m.imageMime) {
      parts.push({ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } });
    }
    return {
      role: m.role === 'model' ? 'model' : 'user',
      parts: parts.length ? parts : [{ text: '...' }]
    };
  });

  const out = await callGemini(key, contents, sysText, mode);
  if (out.error) return res.status(500).json({ error: out.error });

  const reply = out.text.trim();
  if (reply.startsWith('GENERATE_IMAGE:')) {
    return res.json({ text: 'إليك الصورة:', imagePrompt: reply.replace('GENERATE_IMAGE:', '').trim() });
  }
  if (reply.startsWith('GENERATE_VIDEO:')) {
    return res.json({ text: 'إليك الفيديو:', videoPrompt: reply.replace('GENERATE_VIDEO:', '').trim() });
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`IYED AI running on port ${PORT}`));
