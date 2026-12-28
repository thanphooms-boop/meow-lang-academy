// Vercel Serverless Function: /api/chat
// V9.3 ZERO-SIRI & SEPARATED SPEECH/DISPLAY:
// - Supports two modes:
//   1) Default Chat Mode: Calls Gemini 2.5 Flash to return separated JSON:
//      * speechText     -> Short witty Thai ONLY for voice synthesis (NEVER appends English!)
//      * displayText    -> Thai subtitle for screen display
//      * englishExample -> English sentence for screen display ONLY (played separately on demand)
//      Then synthesizes ONLY speechText via Gemini Native Expressive TTS (or optional Google Cloud TTS)
//      and returns Base64 WAV audio + explicit audioError if TTS fails (no silent fallback to Siri!).
//   2) On-Demand TTS Mode (mode: 'tts'): Synthesizes any Thai or English phrase (e.g. englishExample
//      when user taps the separate speaker button, 0.75x slow button, or lesson/theater/story audio).

function pcmBase64ToWavBase64(pcmBase64, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const pcmBuf = Buffer.from(pcmBase64, 'base64');
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]).toString('base64');
}


function detectGibberishInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  // Keyboard smash patterns (Thai & English)
  if (/ฟหกด|่าสว|ผปแอ|ทมใฝ|asdf|qwer|zxcv|hjkl|yuio|bnm,/i.test(s)) return true;
  // Repeated same character 4+ times (e.g., aaaaa, กกกกก)
  if (/(.)\1{3,}/u.test(s)) return true;
  // Only symbols or digits
  if (/^[\d\W_]+$/u.test(s) && s.length >= 2) return true;
  // Pure Latin gibberish: long consonant clusters or zero vowels in 4+ letter word
  const latinWords = s.match(/[a-zA-Z]{4,}/g) || [];
  if (latinWords.length > 0) {
    const weirdLatin = latinWords.filter(w => !/[aeiouy]/i.test(w) || /[bcdfghjklmnpqrstvwxz]{5,}/i.test(w));
    if (weirdLatin.length >= Math.max(1, Math.ceil(latinWords.length * 0.6))) return true;
  }
  // Pure Thai gibberish: 6+ Thai chars with zero vowels/tone marks and no spaces
  if (/^[ก-ฮ]{6,}$/.test(s.replace(/\s+/g, ''))) return true;
  return false;
}

function stripEmojiForSpeech(str) {
  return String(str || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}


function splitTtsChunks(text, maxLen = 170) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > maxLen) {
    let cut = -1;
    for (const sep of ['. ', '! ', '? ', '。', '！', '？', ', ', ' ']) {
      const idx = rest.lastIndexOf(sep, maxLen);
      if (idx > Math.floor(maxLen * 0.45)) {
        cut = idx + sep.length;
        break;
      }
    }
    if (cut <= 0) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.slice(0, 6);
}

async function synthesizeWithFreeUnlimitedTts(text, lang) {
  const clean = stripEmojiForSpeech(text);
  if (!clean) return { audioBase64: '', audioMime: '', audioError: 'Empty text' };
  const tl = lang === 'th' ? 'th' : (lang === 'zh' ? 'zh-CN' : (lang === 'ja' ? 'ja' : 'en'));
  const chunks = splitTtsChunks(clean, 170);
  const mirrors = [
    (q) => `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(q)}`,
    (q) => `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(q)}`
  ];

  const buffers = [];
  for (const chunk of chunks) {
    let chunkBuf = null;
    for (const buildUrl of mirrors) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const r = await fetch(buildUrl(chunk), {
          method: 'GET',
          signal: ctrl.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Referer': 'https://translate.google.com/'
          }
        });
        clearTimeout(timer);
        if (r.ok) {
          const ab = await r.arrayBuffer();
          if (ab && ab.byteLength > 200) {
            chunkBuf = Buffer.from(ab);
            break;
          }
        }
      } catch (e) {
        clearTimeout(timer);
      }
    }
    if (!chunkBuf) {
      return { audioBase64: '', audioMime: '', audioError: 'Free TTS mirror unavailable' };
    }
    buffers.push(chunkBuf);
  }
  const merged = Buffer.concat(buffers);
  return {
    audioBase64: merged.toString('base64'),
    audioMime: 'audio/mpeg',
    audioError: '',
    provider: 'free-unlimited-tts'
  };
}

async function synthesizeWithGoogleCloudTts(cloudKey, text, lang, rate) {
  const isThai = lang === 'th';
  const voiceName = isThai
    ? (process.env.GOOGLE_TTS_TH_VOICE || 'th-TH-Neural2-C')
    : (process.env.GOOGLE_TTS_EN_VOICE || 'en-US-Studio-O');
  const languageCode = isThai ? 'th-TH' : (lang === 'zh' ? 'cmn-CN' : (lang === 'ja' ? 'ja-JP' : 'en-US'));
  const endpoint = `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(cloudKey)}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        input: { text },
        voice: {
          languageCode,
          name: (languageCode === 'th-TH' || languageCode === 'en-US') ? voiceName : undefined
        },
        audioConfig: {
          audioEncoding: 'MP3',
          speakingRate: Math.max(0.65, Math.min(1.35, Number(rate || 1.0)))
        }
      })
    });
    clearTimeout(timer);
    if (!r.ok) {
      const errTxt = await r.text().catch(() => '');
      return { audioBase64: '', audioMime: '', audioError: `Cloud TTS HTTP ${r.status}: ${errTxt.slice(0, 160)}` };
    }
    const j = await r.json();
    if (!j.audioContent) {
      return { audioBase64: '', audioMime: '', audioError: 'Cloud TTS returned empty audioContent' };
    }
    return { audioBase64: j.audioContent, audioMime: 'audio/mpeg', audioError: '' };
  } catch (e) {
    clearTimeout(timer);
    return { audioBase64: '', audioMime: '', audioError: `Cloud TTS error: ${e && e.message ? e.message : String(e)}` };
  }
}

async function generateExpressiveAudio(apiKey, speakScript, opts = {}) {
  const cleanText = stripEmojiForSpeech(speakScript);
  if (!cleanText) {
    return { audioBase64: '', audioMime: '', audioError: 'Empty speechText' };
  }

  const lang = String(opts.lang || 'th').toLowerCase();
  const voiceName = String(opts.voiceName || 'Puck');
  const rage = Math.max(0, Math.min(100, Number(opts.rage || 0)));
  const spice = String(opts.spice || 'sarcastic');
  const rate = Number(opts.rate || 1.0);

  // Optional: If GOOGLE_CLOUD_TTS_KEY is explicitly configured, use Neural2 / Studio voices first
  const cloudTtsKey = (process.env.GOOGLE_CLOUD_TTS_KEY || '').trim();
  if (cloudTtsKey) {
    const cloudRes = await synthesizeWithGoogleCloudTts(cloudTtsKey, cleanText, lang, rate);
    if (cloudRes.audioBase64) return cloudRes;
  }

  // Primary: Gemini Native Expressive TTS using the same GEMINI_API_KEY (via x-goog-api-key header for AQ. & AIza keys)
  const ttsModel = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ttsModel)}:generateContent`;

  let primaryPrompt = '';
  if (lang === 'th') {
    const tonePrefix = rage >= 85
      ? 'Say very fast, heated, exasperated, loud and hilariously furious like a Thai friend losing their mind'
      : rage >= 60
      ? 'Say fast, annoyed, sassy, and dramatically frustrated like a Thai friend scolding you'
      : rage >= 35
      ? 'Say in a teasing, witty, slightly impatient Thai friend tone'
      : spice === 'mild'
      ? 'Say in a warm, cheerful, friendly Thai tone'
      : 'Say in a playful, lively, natural Thai friend tone';
    primaryPrompt = `${tonePrefix}: ${cleanText}`;
  } else {
    const speedPrefix = rate < 0.85
      ? 'Say slowly and clearly'
      : 'Say naturally and clearly';
    primaryPrompt = `${speedPrefix}: ${cleanText}`;
  }

  // Fallback chain prevents HTTP 400 "Model tried to generate text, but it should only be used for TTS"
  const attempts = [
    primaryPrompt,
    `TTS verbatim: ${cleanText}`,
    cleanText
  ];

  // Try Gemini Native Expressive TTS first (if apiKey is present and quota allows)
  let lastErr = '';
  if (apiKey) {
    for (let i = 0; i < attempts.length; i++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6500);
      try {
        const ttsRes = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          signal: ctrl.signal,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: attempts[i] }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName }
                }
              }
            }
          })
        });
        clearTimeout(timer);

        if (!ttsRes.ok) {
          const errText = await ttsRes.text().catch(() => '');
          lastErr = `Gemini TTS HTTP ${ttsRes.status}: ${errText.slice(0, 140)}`;
          if (ttsRes.status === 400 && i < attempts.length - 1) continue;
          break; // Immediately fall through to Free Unlimited TTS on 429/403/5xx!
        }

        const ttsData = await ttsRes.json();
        const parts = ttsData?.candidates?.[0]?.content?.parts || [];
        const inline = parts.find(p => p.inlineData && p.inlineData.data)?.inlineData;
        if (!inline || !inline.data) {
          lastErr = 'Empty Gemini TTS inlineData';
          if (i < attempts.length - 1) continue;
          break;
        }

        const mime = String(inline.mimeType || '').toLowerCase();
        if (mime.includes('wav') || mime.includes('mp3') || mime.includes('mpeg') || mime.includes('ogg')) {
          return { audioBase64: inline.data, audioMime: inline.mimeType, audioError: '' };
        }
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        return {
          audioBase64: pcmBase64ToWavBase64(inline.data, sampleRate, 1, 16),
          audioMime: 'audio/wav',
          audioError: ''
        };
      } catch (e) {
        clearTimeout(timer);
        lastErr = `Gemini TTS timeout/err: ${e && e.message ? e.message : String(e)}`;
        break;
      }
    }
  }

  // Seamless 100% FREE Unlimited Server-Side TTS Fallback (ZERO 429, ZERO Siri, ZERO Billing needed!)
  const freeRes = await synthesizeWithFreeUnlimitedTts(cleanText, lang);
  if (freeRes.audioBase64) return freeRes;
  return { audioBase64: '', audioMime: '', audioError: lastErr || freeRes.audioError || 'TTS unavailable' };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();

  const voiceMap = {
    orb: 'Puck',
    meow: 'Aoede',
    f1: 'Kore',
    f2: 'Aoede',
    m1: 'Charon',
    m2: 'Puck'
  };

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const mode = String(body.mode || 'chat').toLowerCase();
    const charKey = String(body.charKey || 'orb');
    const voiceName = voiceMap[charKey] || 'Puck';

    // MODE 1: On-Demand High-Quality AI Voice Synthesis (for separate English speaker button, 0.75x slow, lessons, theater, stories)
    if (mode === 'tts') {
      const text = String(body.text || '').trim().slice(0, 500);
      if (!text) return res.status(400).json({ error: 'Missing text', audioError: 'ไม่มีข้อความสำหรับสังเคราะห์เสียง' });
      const lang = String(body.lang || 'en').toLowerCase();
      const rate = Number(body.rate || 1.0);
      const rage = Number(body.rage || 0);
      const spice = String(body.spice || 'sarcastic');

      const audioObj = await generateExpressiveAudio(apiKey, text, { lang, voiceName, rage, spice, rate });
      if (!audioObj.audioBase64) {
        return res.status(502).json({
          error: 'TTS_FAILED',
          audioBase64: '',
          audioMime: '',
          audioError: audioObj.audioError || 'ไม่สามารถสร้างไฟล์เสียง AI ได้ในขณะนี้'
        });
      }
      return res.status(200).json({
        audioBase64: audioObj.audioBase64,
        audioMime: audioObj.audioMime,
        audioError: ''
      });
    }

    // MODE 2: Main AI Conversation + Separated speechText (Thai ONLY) & displayText / englishExample
    if (!apiKey) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY_NOT_SET',
        audioError: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Vercel Environment Variables ครับ',
        message: 'Server GEMINI_API_KEY is not configured in Vercel Environment Variables.'
      });
    }
    const userText = String(body.userText || '').trim().slice(0, 800);
    if (!userText) return res.status(400).json({ error: 'Missing userText' });

    const personaStyle = String(body.personaStyle || 'witty Thai best-friend English tutor').slice(0, 400);
    const missionPrompt = String(body.missionPrompt || 'Free-talk English coaching on any topic.').slice(0, 400);
    const spice = String(body.spice || 'sarcastic');
    const spicePrompt = String(body.spicePrompt || 'Sassy, playful, witty Thai friend with zero harsh profanity.').slice(0, 400);
    const rage = Math.max(0, Math.min(100, Number(body.rage || 0)));
    const gibberishStreak = Math.max(0, Math.min(20, Number(body.gibberishStreak || 0)));
    const isGibberishDetected = detectGibberishInput(userText);
    const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
    const wantAudio = body.wantAudio !== false;

    const sysPrompt = `You are ${personaStyle} in a private family English speaking app.
Current Mission: ${missionPrompt}
Sassiness Level: ${spicePrompt}
Current Rage Meter: ${rage}/100 (AI Patience HP: ${100 - rage}/100).

STRICT JSON SEPARATION RULES:
1. "speechText": SHORT, witty, playful Thai ONLY (1-2 punchy sentences like a close Thai friend, e.g. "โอ๊ย แหม... พูดแบบนี้ฝรั่งงงตาแตกแล้วนะ!").
   - CRITICAL: "speechText" is sent DIRECTLY to Thai voice synthesis. NEVER put English sentences, English examples, or translations inside "speechText"! Keep it 100% spoken Thai.
2. "displayText": The Thai subtitle shown on screen (same natural Thai message as speechText, can include emojis).
3. "englishExample": The corrected English sentence or natural English reply (1-2 crisp sentences) for SCREEN DISPLAY ONLY (the user taps a separate speaker button to hear it).
4. ALWAYS include Thai phonetic pronunciation ("en_phonetic_th") and natural Thai translation ("en_th") for "englishExample".
5. GIBBERISH / UNREADABLE INPUT RULE (CRITICAL — detected=${isGibberishDetected}, consecutiveGibberishStreak=${gibberishStreak}):
   If the user typed unreadable gibberish, keyboard smash (e.g. "asdfgh", "ฟหกด่าสว", random letters/symbols), or nonsense that cannot be read as normal Thai or English:
   - Set isMistake=true and isGibberish=true.
   - Speak like a REAL expressive Thai friend reacting naturally (NEVER robotic, NEVER repeat the same line twice — invent fresh colorful Thai dialogue every turn!).
   - Explicitly tell them to type like a human ("พิมพ์ภาษาคนหน่อย!").
   - Escalate emotion by consecutiveGibberishStreak and current rage (${rage}/100):
     * Streak 0–1 (mild tease): playful disbelief (e.g. แมวเดินเหยียบคีย์บอร์ดเหรอ? พิมพ์ภาษาคนหน่อยสิ!), rage_delta: +25, orb_expr: "eyeroll".
     * Streak 2 (getting heated): annoyed, longer expressive rant asking what alien language this is and challenging them to type a real English phrase, rage_delta: +30, orb_expr: "annoyed".
     * Streak 3+ or rage >= 70 (FULL RAGE): hilarious fiery Thai rant (e.g. โอ๊ยยย พอแล้ววว! พิมพ์ภาษาคนหน่อยโว้ย ความดันจะขึ้นแล้วนะ นี่นิ้วพันกันหรือตั้งใจปั่นกันเนี่ย!), rage_delta: +35, orb_expr: "rage".
   - Put a super easy starter English sentence in "englishExample" so they can recover.
6. If the user typed readable English with a mistake (or readable Thai/Tinglish):
   set isMistake=true, isGibberish=false, react naturally like a witty Thai conversation partner in "speechText" & "displayText", explain briefly in "grammar_th", list "wrong_words" & "good_words", set rage_delta (+14 to +28), set orb_expr ("eyeroll"|"annoyed"|"rage"), and put the exact corrected English sentence in "englishExample".
7. If the user spoke good natural English:
   set isMistake=false, isGibberish=false, react warmly and conversationally in Thai ("speechText" & "displayText") like a real friend chatting, lower rage_delta (-20), set orb_expr ("proud"|"smirk"), and put the natural English follow-up in "englishExample".
8. Reply ONLY with valid JSON:
{"isMistake":true,"isGibberish":false,"speechText":"คำพูดภาษาไทยล้วนที่เป็นธรรมชาติ มีอารมณ์เหมือนคนคุยกันจริง สำหรับอ่านออกเสียงเท่านั้น ห้ามมีประโยคอังกฤษต่อท้าย","displayText":"คำซับไตเติลภาษาไทยสำหรับแสดงบนหน้าจอ","englishExample":"Exact corrected or conversational English sentence for screen display only","en_phonetic_th":"คำอ่านภาษาไทยของ englishExample","en_th":"คำแปลภาษาไทยของ englishExample","grammar_th":"สรุปหลักไวยากรณ์สั้นๆ ภาษาไทย","wrong_words":["คำผิด"],"good_words":["คำถูก"],"rage_delta":20,"orb_expr":"normal|smirk|eyeroll|annoyed|rage|proud","suggestions":["ประโยคแนะนำ 1","ประโยคแนะนำ 2"]}`;

    const contents = [
      ...history.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: String(m.text || '').slice(0, 600) }]
      })),
      { role: 'user', parts: [{ text: userText }] }
    ];

    const chatModels = [process.env.GEMINI_MODEL || 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
    let upstream = null;
    let lastChatErr = '';
    for (let mi = 0; mi < chatModels.length; mi++) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chatModels[mi])}:generateContent`;
      upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.85,
            maxOutputTokens: 520,
            responseMimeType: 'application/json'
          }
        })
      });
      if (upstream.ok) break;
      lastChatErr = await upstream.text().catch(() => '');
      if (upstream.status !== 429 && upstream.status !== 503) break;
    }

    if (!upstream || !upstream.ok) {
      return res.status(upstream ? upstream.status : 502).json({ error: 'UPSTREAM_GEMINI_ERROR', detail: lastChatErr.slice(0, 300) });
    }

    const data = await upstream.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) return res.status(502).json({ error: 'EMPTY_AI_RESPONSE' });

    const parsed = JSON.parse(rawText.replace(/^```json\s*|\s*```$/g, '').trim());
    const speechText = String(parsed.speechText || parsed.th_roast || parsed.displayText || '').trim();
    const displayText = String(parsed.displayText || parsed.th_roast || speechText).trim();
    const englishExample = String(parsed.englishExample || parsed.en || '').trim();

    const isGib = !!parsed.isGibberish || isGibberishDetected;
    const nextRage = Math.max(0, Math.min(100, rage + Number(parsed.rage_delta || (isGib ? 28 : 0))));
    const recommendedRate = nextRage >= 85 ? 1.08 : (nextRage >= 60 ? 1.04 : 1.0);
    const result = {
      isMistake: !!parsed.isMistake || isGib || (Array.isArray(parsed.wrong_words) && parsed.wrong_words.length > 0),
      isGibberish: isGib,
      speechText,
      displayText,
      englishExample,
      recommendedRate,
      // Keep aliases for backward compatibility in UI state/Mistake Deck
      th_roast: displayText,
      en: englishExample,
      en_phonetic_th: String(parsed.en_phonetic_th || ''),
      en_th: String(parsed.en_th || ''),
      grammar_th: String(parsed.grammar_th || ''),
      wrong_words: Array.isArray(parsed.wrong_words) ? parsed.wrong_words : [],
      good_words: Array.isArray(parsed.good_words) ? parsed.good_words : [],
      rage_delta: Number(parsed.rage_delta || 0),
      orb_expr: String(parsed.orb_expr || 'smirk'),
      suggestions: Array.isArray(parsed.suggestions) && parsed.suggestions.length
        ? parsed.suggestions.slice(0, 2)
        : [englishExample || "Let's try again!", 'Tell me more!'],
      audioBase64: '',
      audioMime: '',
      audioError: ''
    };

    // Synthesize ONLY speechText (100% Thai — NEVER append englishExample!)
    if (wantAudio && result.speechText) {
      const audioObj = await generateExpressiveAudio(apiKey, result.speechText, {
        lang: 'th',
        voiceName,
        rage: nextRage,
        spice,
        rate: recommendedRate
      });
      result.audioBase64 = audioObj.audioBase64 || '';
      result.audioMime = audioObj.audioMime || '';
      result.audioError = audioObj.audioError || '';
    }

    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({
      error: 'SERVER_ERROR',
      audioError: 'เซิร์ฟเวอร์ขัดข้อง: ' + String(err && err.message ? err.message : err),
      message: String(err && err.message ? err.message : err)
    });
  }
};
