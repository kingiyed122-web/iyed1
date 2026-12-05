const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '15mb' }));

app.get('/api/ping', (req, res) => {
  res.json({ ok: true });
});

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
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(12000)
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

async function generateImageHQ(apiKey, engPrompt) {
  const imageModels = ['gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'];
  for (const model of imageModels
