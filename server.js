const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (_, res) => res.json({ ok: true }));

async function fetchUrlText(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
    const html = await r.text();
    return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
  } catch (e) { return ''; }
}

async function fetchWebSearch(query) {
  try {
    const r = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000)
    });
    const html = await r.text();
    const snippets = [], re = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) !== null && snippets.length < 5) {
      snippets.push(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    }
    if (snippets.length) return snippets.join('\n- ');
  } catch (_) {}
  return '';
}

async function generateCloudflareImage(prompt) {
  const acc = process.env.CF_ACCOUNT_ID;
  const tok = process.env.CF_API_TOKEN;
  if (!acc || !tok) return null;

  const r = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tok}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prompt, steps: 4 }),
      signal: AbortSignal.timeout(55000)
    }
  );
  const ct = r.headers.get('content-type') || '';
  if (r.ok && ct.startsWith('image/')) {
    const buf = Buffer.from(await r.arrayBuffer());
    return `data:${ct};base64,${buf.toString('base64')}`;
  }
  const data = await r.json();
  if (r.ok && data?.result?.image) {
    return `data:image/jpeg;base64,${data.result.image}`;
  }
  throw new Error(data?.errors?.[0]?.message || 'تعذر توليد الصورة عبر Cloudflare.');
}

async function callGemini(key, contents, sysText, mode) {
  const models = (mode === 'deep' || mode === 'multi')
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
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({
              contents,
              systemInstruction: { parts: [{ text: sysText }] },
              generationConfig: { temperature: mode === 'creative' ? 0.9 : 0.7 }
            }),
            signal: AbortSignal.timeout(25000)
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
      } catch (e) { lastErr = e.message; }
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
      if (pageText) extraContext += `\n\n[محتوى الصفحة]:\n${pageText}`;
    } else if (/^(ابحث في الويب عن:|بحث حي:)/i.test(lastUser.text.trim()) || /(أخبار اليوم|سعر |نتيجة مباراة|الطقس اليوم)/i.test(lastUser.text)) {
      const searchRes = await fetchWebSearch(lastUser.text.replace(/^(ابحث في الويب عن:|بحث حي:)/i, '').trim());
      if (searchRes) extraContext += `\n\n[نتائج البحث الحي]:\n- ${searchRes}`;
    }
  }

  const baseRules = `\nقواعد الوسائط والرسوم البيانية:
1. إذا طلب المستخدم رسم أو إنشاء صورة جديدة، رد فقط في سطر واحد:
GENERATE_IMAGE: <وصف إنجليزي دقيق ومفصل جداً يذكر كل العناصر المطلوبة بوضوح>
2. إذا طلب المستخدم إنشاء أو صنع فيديو، رد فقط في سطر واحد:
GENERATE_VIDEO: <وصف إنجليزي دقيق للمشهد والحركة في الفيديو>
3. إذا طلب المستخدم مخططاً بيانياً أو تحليل أرقام/ميزانية، اشرح باختصار ثم أضف في آخر سطر:
CHART_JSON: {"type":"bar","labels":["ع1","ع2","ع3"],"label":"القيمة","data":[10,20,30]}`;

  const sysText = (system || 'أنت NEXUS AI، نظام ذكاء اصطناعي متقدم وعملي تساعد في تحليل المشاريع، مراجعة الأكواد، البيانات، البحث الحي، وتحليل الصور والملفات بنفس لغة المستخدم.') + baseRules;

  const contents = messages.slice(-14).map((m, idx) => {
    const parts = [];
    const txt = (m.text || '') + (idx === messages.length - 1 ? extraContext : '');
    if (txt.trim()) parts.push({ text: txt });
    if (m.imageBase64 && m.imageMime) parts.push({ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } });
    return { role: m.role === 'model' ? 'model' : 'user', parts: parts.length ? parts : [{ text: '...' }] };
  });

  const out = await callGemini(key, contents, sysText, mode);
  if (out.error) return res.status(500).json({ error: out.error });

  const reply = out.text.trim();
  const isImgCmd = /^GENERATE(?:_IMAGE)?\b/i.test(reply) || /^(ارسم|انش[ئء] صور|صورة |اصنع صور)/i.test((lastUser.text || '').trim());
  if (isImgCmd) {
    let engPrompt = reply.replace(/^GENERATE(?:_IMAGE)?\s*[:\-]?\s*/i, '').trim();
    if (engPrompt.length < 5) {
      const tr = await callGemini(key, [{ role: 'user', parts: [{ text: `Describe this image request in detailed English (1 sentence): ${lastUser.text}` }] }], 'Return ONLY the English image description.', 'daily');
      engPrompt = tr.text ? tr.text.trim() : lastUser.text;
    }
    try {
      const cfUrl = await generateCloudflareImage(engPrompt);
      if (cfUrl) return res.json({ text: 'إليك الصورة:', imageUrl: cfUrl });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    return res.json({ text: 'إليك الصورة:', imagePrompt: engPrompt });
  }
  if (reply.startsWith('GENERATE_VIDEO:')) {
    return res.json({ text: 'إليك الفيديو:', videoPrompt: reply.replace('GENERATE_VIDEO:', '').trim() });
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`NEXUS AI running on port ${PORT}`));
