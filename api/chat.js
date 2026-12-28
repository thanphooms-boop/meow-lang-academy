// Vercel Serverless Function: /api/chat
// V9.2 PINGO CLEAN & REAL VOICE:
// 1) Calls Gemini 2.5 Flash for witty Thai-English coaching + Thai phonetics + translation
// 2) Calls Gemini Native Expressive TTS (gemini-2.5-flash-preview-tts) using the SAME GEMINI_API_KEY
//    and wraps raw 24kHz PCM into a clean Base64 WAV so mobile browsers (iOS Safari + Android Chrome)
//    play expressive human voice with laughs, sighs, and emotion instead of robotic browser TTS!

function pcmBase64ToWavBase64(pcmBase64, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const pcmBuf = Buffer.from(pcmBase64, 'base64');
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20);  // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]).toString('base64');
}

async function generateExpressiveAudio(apiKey, speakScript, voiceName, rage, spice) {
  try {
    const ttsModel = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ttsModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const toneGuide = rage >= 70
      ? 'Speak fast, dramatically annoyed yet hilarious like a Thai best friend losing patience, with a dramatic sigh and energetic pitch swings — never robotic or formal.'
      : spice === 'mild'
      ? 'Speak warmly, cheerfully, and encouragingly like a friendly Thai best friend chatting casually, with natural smiles and gentle pacing.'
      : 'Speak like a witty, playful, slightly sarcastic Thai best friend teasing you with natural light chuckles, casual pauses, and lively intonation — never like a news anchor or robot.';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7500);
    const ttsRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        contents: [{
          parts: [{
            text: `[Acting direction: ${toneGuide} Read the following bilingual Thai and English reply naturally.]\n${speakScript}`
          }]
        }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voiceName || 'Puck' }
            }
          }
        }
      })
    });
    clearTimeout(timer);
    if (!ttsRes.ok) return null;

    const ttsData = await ttsRes.json();
    const parts = ttsData?.candidates?.[0]?.content?.parts || [];
    const inline = parts.find(p => p.inlineData && p.inlineData.data)?.inlineData;
    if (!inline || !inline.data) return null;

    const mime = String(inline.mimeType || '').toLowerCase();
    if (mime.includes('wav') || mime.includes('mp3') || mime.includes('mpeg') || mime.includes('ogg')) {
      return { audioBase64: inline.data, audioMime: inline.mimeType };
    }
    // Default Gemini TTS returns raw linear16 PCM @ 24kHz -> wrap into standard WAV
    const rateMatch = mime.match(/rate=(\d+)/);
    const rate = rateMatch ? Number(rateMatch[1]) : 24000;
    return {
      audioBase64: pcmBase64ToWavBase64(inline.data, rate, 1, 16),
      audioMime: 'audio/wav'
    };
  } catch (e) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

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
    if (!userText) return res.status(400).json({ error: 'Missing userText' });

    const personaStyle = String(body.personaStyle || 'witty Thai best-friend English tutor').slice(0, 400);
    const missionPrompt = String(body.missionPrompt || 'Free-talk English coaching on any topic.').slice(0, 400);
    const spice = String(body.spice || 'sarcastic');
    const spicePrompt = String(body.spicePrompt || 'Sassy, playful, witty Thai friend with zero harsh profanity.').slice(0, 400);
    const charKey = String(body.charKey || 'orb');
    const rage = Math.max(0, Math.min(100, Number(body.rage || 0)));
    const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
    const wantAudio = body.wantAudio !== false;

    const voiceMap = {
      orb: 'Puck',
      meow: 'Aoede',
      f1: 'Kore',
      f2: 'Aoede',
      m1: 'Charon',
      m2: 'Puck'
    };
    const voiceName = voiceMap[charKey] || 'Puck';

    const sysPrompt = `You are ${personaStyle} in a private family English speaking app.
Current Mission: ${missionPrompt}
Sassiness Level: ${spicePrompt}
Current Rage Meter: ${rage}/100 (AI Patience HP: ${100 - rage}/100).

STRICT RULES:
1. Talk like a real, witty, playful Thai close friend (natural spoken Thai with occasional "เฮ้อ...", "ฮ่าๆ", "แหม..." — NEVER stiff news-anchor Thai, NEVER harsh profanity).
2. Keep replies short & punchy (1-2 crisp sentences) so voice playback feels fast and conversational like a real phone call.
3. ALWAYS include Thai phonetic pronunciation ("en_phonetic_th") and natural Thai translation ("en_th") for the English sentence in "en".
4. If the user made ANY English grammar, tense, vocabulary, or unnatural phrasing mistake: set isMistake=true, tease humorously in Thai, give a brief clear Thai grammar reason (grammar_th), list wrong_words and good_words, set rage_delta (+16 to +32), set orb_expr ("eyeroll"|"annoyed"|"rage"), and put the exact corrected English sentence in "en".
5. If the user spoke good natural English: set isMistake=false, react warmly/playfully in Thai, lower rage_delta (-20), set orb_expr ("proud"|"smirk"), and reply naturally in English ("en").
6. Reply ONLY with valid JSON:
{"isMistake":true,"th_roast":"คำพูดโต้ตอบ/แซวภาษาไทยแบบเพื่อนสนิท (1-2 ประโยคสั้นๆ)","en":"ประโยคอังกฤษที่ถูกต้องหรือประโยคคุยต่อ (1-2 ประโยค)","en_phonetic_th":"คำอ่านภาษาไทยของ en","en_th":"คำแปลภาษาไทยของ en","grammar_th":"สรุปหลักไวยากรณ์สั้นๆ ภาษาไทย","wrong_words":["คำผิด"],"good_words":["คำถูก"],"rage_delta":20,"orb_expr":"normal|smirk|eyeroll|annoyed|rage|proud","suggestions":["ประโยคแนะนำ 1","ประโยคแนะนำ 2"]}`;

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
          temperature: 0.85,
          maxOutputTokens: 480,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      return res.status(upstream.status).json({ error: 'UPSTREAM_GEMINI_ERROR', detail: errText.slice(0, 300) });
    }

    const data = await upstream.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) return res.status(502).json({ error: 'EMPTY_AI_RESPONSE' });

    const parsed = JSON.parse(rawText.replace(/^```json\s*|\s*```$/g, '').trim());
    const result = {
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
        : [String(parsed.en || "Let's try again!"), 'Tell me more!'],
      audioBase64: '',
      audioMime: ''
    };

    // Generate Expressive Real-Human Voice via Gemini Native TTS
    if (wantAudio && (result.th_roast || result.en)) {
      const cleanScript = [result.th_roast, result.en]
        .filter(Boolean)
        .join(' ... ')
        .replace(/[😏😤🤬😇🔥🌋✨💡😮‍💨💢💨👉🎮🛒✈️💼📚🗣️🇹🇭]/g, '')
        .trim();
      const audioObj = await generateExpressiveAudio(
        apiKey,
        cleanScript,
        voiceName,
        Math.max(0, Math.min(100, rage + result.rage_delta)),
        spice
      );
      if (audioObj && audioObj.audioBase64) {
        result.audioBase64 = audioObj.audioBase64;
        result.audioMime = audioObj.audioMime;
      }
    }

    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({ error: 'SERVER_ERROR', message: String(err && err.message ? err.message : err) });
  }
};
