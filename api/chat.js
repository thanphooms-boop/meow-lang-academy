// Vercel Serverless Function: /api/chat
// Keeps GEMINI_API_KEY strictly on the server (Vercel Environment Variables)
// Set GEMINI_API_KEY in Vercel Dashboard -> Project Settings -> Environment Variables

module.exports = async function handler(req, res) {
  // Basic CORS headers for same-origin / preview domains
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY_NOT_SET',
      message: 'Server GEMINI_API_KEY is not configured in Vercel Environment Variables.'
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const userText = String(body.userText || '').trim().slice(0, 800);
    if (!userText) {
      return res.status(400).json({ error: 'Missing userText' });
    }

    const personaStyle = String(body.personaStyle || 'friendly Thai-English speaking coach').slice(0, 400);
    const missionPrompt = String(body.missionPrompt || 'Free-talk English coaching on any topic.').slice(0, 400);
    const spicePrompt = String(body.spicePrompt || 'Sassy, witty, friendly Thai tutor with zero harsh profanity.').slice(0, 400);
    const rage = Math.max(0, Math.min(100, Number(body.rage || 0)));
    const history = Array.isArray(body.history) ? body.history.slice(-8) : [];

    const sysPrompt = `You are ${personaStyle} in a private family English learning app.
Current Mission: ${missionPrompt}
Sassiness Level: ${spicePrompt}
Current Rage Meter: ${rage}/100 (AI Patience HP: ${100 - rage}/100).

STRICT RULES:
1. Communicate and explain PRIMARILY IN CLEAR, FUNNY, FAMILY-FRIENDLY THAI (th_roast + grammar_th). Never use harsh or abusive profanity.
2. ALWAYS include Thai phonetic pronunciation ("en_phonetic_th", e.g., "เยส-เทอร์-เดย์ ไอ เว้นท์ ทู บาย คอฟ-ฟี่") AND natural Thai translation ("en_th") for the English sentence in "en", so beginners and older family members can read along effortlessly.
3. If the user made ANY English grammar, tense, vocabulary, or phrasing mistake: set isMistake=true, tease/roast humorously in Thai, explain the grammar simply in Thai (grammar_th), list wrong_words and good_words, set rage_delta (+16 to +32), set orb_expr ("eyeroll"|"annoyed"|"rage"), and put the exact corrected English sentence in "en" for them to repeat.
4. If the user spoke good natural English: set isMistake=false, react in character in Thai, lower rage_delta (-20), set orb_expr ("proud"|"smirk"), and reply naturally in English ("en", 1-2 short clear sentences) to keep the conversation going.
5. Reply ONLY with valid JSON (no markdown fences):
{"isMistake":true,"th_roast":"คำพูดโต้ตอบ/แซวภาษาไทย (1-2 ประโยค)","en":"ประโยคภาษาอังกฤษที่ถูกต้องหรือประโยคคุยต่อ (1-2 ประโยค)","en_phonetic_th":"คำอ่านออกเสียงภาษาไทยของประโยค en แบบอ่านตามง่ายๆ","en_th":"คำแปลภาษาไทยของประโยค en","grammar_th":"สรุปหลักไวยากรณ์หรือคำศัพท์สั้นๆ เป็นภาษาไทย","wrong_words":["คำที่ผิด"],"good_words":["คำที่ถูก"],"rage_delta":20,"orb_expr":"normal|smirk|eyeroll|annoyed|rage|proud","suggestions":["ประโยคแนะนำ 1","ประโยคแนะนำ 2"]}`;

    const contents = [
      ...history.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: String(m.text || '').slice(0, 600) }]
      })),
      { role: 'user', parts: [{ text: userText }] }
    ];

    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sysPrompt }] },
        contents,
        generationConfig: {
          temperature: 0.82,
          maxOutputTokens: 520,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      return res.status(upstream.status).json({
        error: 'UPSTREAM_GEMINI_ERROR',
        detail: errText.slice(0, 300)
      });
    }

    const data = await upstream.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
      return res.status(502).json({ error: 'EMPTY_AI_RESPONSE' });
    }

    const parsed = JSON.parse(rawText.replace(/^```json\s*|\s*```$/g, '').trim());
    return res.status(200).json({
      isMistake: !!parsed.isMistake || (Array.isArray(parsed.wrong_words) && parsed.wrong_words.length > 0),
      th_roast: String(parsed.th_roast || ''),
      en: String(parsed.en || ''),
      en_phonetic_th: String(parsed.en_phonetic_th || ''),
      en_th: String(parsed.en_th || ''),
      grammar_th: String(parsed.grammar_th || ''),
      wrong_words: Array.isArray(parsed.wrong_words) ? parsed.wrong_words : [],
      good_words: Array.isArray(parsed.good_words) ? parsed.good_words : [],
      rage_delta: Number(parsed.rage_delta || 0),
      orb_expr: String(parsed.orb_expr || 'smirk'),
      suggestions: Array.isArray(parsed.suggestions) && parsed.suggestions.length
        ? parsed.suggestions.slice(0, 2)
        : [String(parsed.en || "Let's try again!"), 'Tell me more!']
    });
  } catch (err) {
    return res.status(500).json({
      error: 'SERVER_ERROR',
      message: String(err && err.message ? err.message : err)
    });
  }
}
