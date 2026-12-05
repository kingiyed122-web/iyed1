const express = require('express');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));
app.get('/api/ping', (_, res) => res.json({ ok: true }));

async function gemini(key, contents, sys) {
  for (const m of ['gemini-3.8-flash', 'gemini-2.5-flash']) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents, systemInstruction: { parts: [{ text: sys }] }, generationConfig: { temperature: 0.75 } }),
        signal: AbortSignal.timeout(12000)
      });
      const d = await r.json();
      const t = d?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (r.ok && t) return { text: t };
    } catch (_) {}
  }
  return { error: 'تعذر الاتصال بـ Gemini.' };
}

async function makeImage(key, prompt) {
  for (const m of ['gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image']) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } }),
        signal: AbortSignal.timeout(15000)
      });
      const d = await r.json();
      const p = d?.candidates?.[0]?.content?.parts?.find(x => x.inlineData?.data);
      if (r.ok && p) return `data:${p.inlineData.mimeType || 'image/png'};base64,${p.inlineData.data}`;
    } catch (_) {}
  }
  const s = await fetch('https://stablehorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': '0000000000' },
    body: JSON.stringify({ prompt: `${prompt}, detailed, sharp`, params: { width: 512, height: 512, steps: 18, karras: true, n: 1 }, r2: true })
  });
  const sd = await s.json();
  if (!s.ok || !sd.id) throw new Error('تعذر بدء الصورة.');
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 1500));
    const st = await (await fetch(`https://stablehorde.net/api/v2/generate/status/${sd.id}`)).json();
    if (st.done && st.generations?.[0]) return st.generations[0].img.startsWith('http') ? st.generations[0].img : `data:image/webp;base64,${st.generations[0].img}`;
    if (st.faulted) throw new Error('تعذر توليد الصورة.');
  }
  throw new Error('خادم الصور مزدحم، حاول مجدداً.');
}

app.post('/api/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'أضف GEMINI_API_KEY في Render.' });
  const msgs = req.body.messages || [];
  const sys = 'أنت IYED AI، مساعد ذكاء اصطناعي شامل وسريع. تجيب على كل الأسئلة، تكتب الأكواد، وتحلل الصور المرفوعة. إذا طلب المستخدم رسم أو إنشاء صورة جديدة، رد فقط بـ: GENERATE_IMAGE: <وصف إنجليزي دقيق للصورة>';
  const contents = msgs.slice(-12).map(m => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [...(m.text ? [{ text: m.text }] : []), ...(m.imageBase64 ? [{ inlineData: { mimeType: m.imageMime, data: m.imageBase64 } }] : [])]
  }));
  const out = await gemini(key, contents, sys);
  if (out.error) return res.status(500).json({ error: out.error });
  const reply = out.text.trim();
  if (reply.startsWith('GENERATE_IMAGE:')) {
    try { return res.json({ text: 'إليك الصورة:', imageUrl: await makeImage(key, reply.slice(15).trim()) }); }
    catch (e) { return res.json({ text: e.message }); }
  }
  res.json({ text: reply });
});

app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log('IYED AI on ' + PORT));
