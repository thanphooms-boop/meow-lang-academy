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
  // Only symbols or digits with ZERO Thai or Latin letters (fixes \W false-positive on Thai!)
  if (!/[a-zA-Z\u0E00-\u0E7F]/.test(s) && s.length >= 2) return true;
  // Pure Latin gibberish: long consonant clusters or zero vowels in 4+ letter word
  const latinWords = s.match(/[a-zA-Z]{4,}/g) || [];
  if (latinWords.length > 0) {
    const weirdLatin = latinWords.filter(w => !/[aeiouy]/i.test(w) || /[bcdfghjklmnpqrstvwxz]{5,}/i.test(w));
    if (weirdLatin.length >= Math.max(1, Math.ceil(latinWords.length * 0.6))) return true;
  }
  // Pure Thai consonant smash: 8+ Thai consonants with zero vowels/tone marks
  if (/^[ก-ฮ]{8,}$/.test(s.replace(/\s+/g, ''))) return true;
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
      const timer = setTimeout(() => ctrl.abort(), 3600);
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

async function synthesizeWithGoogleCloudTts(cloudKey, text, lang, rate, isMale = false) {
  const isThai = lang === 'th';
  const voiceName = isThai
    ? (process.env.GOOGLE_TTS_TH_VOICE || 'th-TH-Neural2-C')
    : (isMale
        ? (process.env.GOOGLE_TTS_EN_MALE_VOICE || 'en-US-Studio-Q')
        : (process.env.GOOGLE_TTS_EN_VOICE || 'en-US-Studio-O'));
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


function collectGeminiApiKeys(primaryKey) {
  const rawList = [
    primaryKey,
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GOOGLE_API_KEY
  ];
  const seen = new Set();
  const out = [];
  for (const k of rawList) {
    const clean = String(k || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function synthesizeWithAzureSpeech(azureKey, azureRegion, cleanText, lang, rate, isMale, rage) {
  const region = String(azureRegion || 'southeastasia').trim();
  const isThai = lang === 'th';
  const isZh = lang === 'zh';
  const isJa = lang === 'ja';
  const voiceName = isThai
    ? (isMale ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural')
    : isZh
    ? (isMale ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural')
    : isJa
    ? (isMale ? 'ja-JP-KeitaNeural' : 'ja-JP-NanamiNeural')
    : (isMale ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural');

  const xmlLang = isThai ? 'th-TH' : (isZh ? 'zh-CN' : (isJa ? 'ja-JP' : 'en-US'));
  const ratePct = Math.round(((Math.max(0.7, Math.min(1.25, Number(rate || 1.0))) - 1.0) * 100) + (rage >= 70 ? 6 : 0));
  const rateStr = (ratePct >= 0 ? '+' : '') + ratePct + '%';
  const ssml = `<speak version='1.0' xml:lang='${xmlLang}'><voice name='${voiceName}'><prosody rate='${rateStr}'>${escapeXml(cleanText)}</prosody></voice></speak>`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3600);
  try {
    const res = await fetch(`https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': azureKey,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'MeowLangAcademy/10.2'
      },
      signal: ctrl.signal,
      body: ssml
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return { audioBase64: '', audioMime: '', audioError: `Azure TTS HTTP ${res.status}: ${errTxt.slice(0, 100)}` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 256) return { audioBase64: '', audioMime: '', audioError: 'Empty Azure audio' };
    return { audioBase64: buf.toString('base64'), audioMime: 'audio/mpeg', audioError: '', audioEngine: 'azure' };
  } catch (e) {
    clearTimeout(timer);
    return { audioBase64: '', audioMime: '', audioError: `Azure error: ${e && e.message ? e.message : String(e)}` };
  }
}

async function synthesizeWithElevenLabs(elevenKey, cleanText, lang, rage, isMale = false) {
  // Distinct studio human voices: Male (George) vs Female (Sarah) — eleven_v3 supports Thai natively!
  const voiceId = isMale
    ? (process.env.ELEVENLABS_MALE_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb').trim()
    : (process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL').trim();
  const isThai = lang === 'th' || /[\u0E00-\u0E7F]/.test(cleanText);
  const modelId = isThai ? 'eleven_v3' : 'eleven_flash_v2_5';
  const emoTag = rage >= 80 ? '[angry] ' : (rage >= 55 ? '[sighs] ' : '[happily] ');
  const payload = isThai
    ? { text: emoTag + cleanText, model_id: modelId, language_code: 'th', voice_settings: { stability: 0.5 } }
    : { text: cleanText, model_id: modelId, voice_settings: { stability: 0.5, similarity_boost: 0.75 } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': elevenKey
      },
      signal: ctrl.signal,
      body: JSON.stringify(payload)
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return { audioBase64: '', audioMime: '', audioError: `ElevenLabs HTTP ${res.status}: ${errTxt.slice(0, 100)}` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 256) return { audioBase64: '', audioMime: '', audioError: 'Empty ElevenLabs audio' };
    return { audioBase64: buf.toString('base64'), audioMime: 'audio/mpeg', audioError: '', audioEngine: 'elevenlabs' };
  } catch (e) {
    clearTimeout(timer);
    return { audioBase64: '', audioMime: '', audioError: `ElevenLabs error: ${e && e.message ? e.message : String(e)}` };
  }
}

async function generateExpressiveAudio(apiKey, speakScript, opts = {}) {
  const cleanText = stripEmojiForSpeech(speakScript);
  if (!cleanText) {
    return { audioBase64: '', audioMime: '', audioError: 'Empty speechText' };
  }

  const lang = String(opts.lang || 'th').toLowerCase();
  const charKey = String(opts.charKey || 'f1').toLowerCase();
  const isMale = (charKey === 'm1' || charKey === 'm2' || charKey === 'orb' || charKey === 'male');
  const voiceName = String(opts.voiceName || (isMale ? 'Charon' : 'Aoede'));
  const rage = Math.max(0, Math.min(100, Number(opts.rage || 0)));
  const spice = String(opts.spice || 'sarcastic');
  const rate = Number(opts.rate || 1.0);

  // Tier 0A: ElevenLabs Studio Human Multilingual Voice (Male: Josh / Female: Sarah — 10k chars/mo free, zero card)
  const elevenKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (elevenKey) {
    const elRes = await synthesizeWithElevenLabs(elevenKey, cleanText, lang, rage, isMale);
    if (elRes.audioBase64) return elRes;
  }

  // Tier 0B: Microsoft Azure Speech F0 (500,000 chars/mo FREE — th-TH-NiwatNeural / PremwadeeNeural & en-US-Andrew/AvaMultilingualNeural!)
  const azureKey = (process.env.AZURE_SPEECH_KEY || '').trim();
  if (azureKey) {
    const azureRegion = (process.env.AZURE_SPEECH_REGION || 'southeastasia').trim();
    const azRes = await synthesizeWithAzureSpeech(azureKey, azureRegion, cleanText, lang, rate, isMale, rage);
    if (azRes.audioBase64) return azRes;
  }

  // Tier 0C: Google Cloud TTS (Studio-Q Male / Studio-O Female / Neural2-C Thai)
  const cloudTtsKey = (process.env.GOOGLE_CLOUD_TTS_KEY || '').trim();
  if (cloudTtsKey) {
    const cloudRes = await synthesizeWithGoogleCloudTts(cloudTtsKey, cleanText, lang, rate, isMale);
    if (cloudRes.audioBase64) return { ...cloudRes, audioEngine: 'gcp-tts' };
  }

  // Tier 1: Gemini Native Expressive TTS (Multi-key free rotation, Male: Charon/Puck, Female: Aoede/Kore)
  const ttsModel = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ttsModel)}:generateContent`;

  let primaryPrompt = '';
  if (lang === 'th') {
    const tonePrefix = rage >= 85
      ? 'Speak like a real Bangkok Thai friend on a phone call, super animated, fast, exasperated, laughing in disbelief with natural breath pauses and expressive rising-falling Thai intonation (NEVER robotic or announcer-like)'
      : rage >= 60
      ? 'Speak like a real close Thai friend teasing and scolding casually, lively pacing, natural human breath pauses, expressive pitch and authentic Bangkok Thai accent (NOT robotic AI)'
      : rage >= 35
      ? 'Speak like a real Thai friend chatting face-to-face, witty, slightly cheeky, relaxed conversational rhythm with natural pauses and authentic Thai intonation'
      : spice === 'mild'
      ? 'Speak like a warm, friendly real Thai person talking casually on a voice call, natural breathing, gentle smile in the voice, authentic Bangkok Thai cadence'
      : 'Speak like a real close Thai friend talking naturally on a voice call, lively conversational rhythm, subtle laugh/smile, natural pauses and human Thai accent (never stiff or robotic)';
    primaryPrompt = `${tonePrefix}: ${cleanText}`;
  } else {
    const speedPrefix = rate < 0.85
      ? 'Speak like a warm native English friend explaining slowly and clearly with natural human rhythm and gentle pauses'
      : 'Speak like a natural native English speaker talking casually to a friend with authentic rhythm, stress, and human warmth';
    primaryPrompt = `${speedPrefix}: ${cleanText}`;
  }

  // Fallback chain prevents HTTP 400 "Model tried to generate text, but it should only be used for TTS"
  const attempts = [
    primaryPrompt,
    `TTS verbatim: ${cleanText}`,
    cleanText
  ];

  // Try Gemini Native Expressive Human TTS across all configured free keys (GEMINI_API_KEY, _2, _3)
  let lastErr = '';
  const allKeys = collectGeminiApiKeys(apiKey);
  for (const currentKey of allKeys) {
    let quotaHit = false;
    for (let i = 0; i < attempts.length; i++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3200);
      try {
        const ttsRes = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': currentKey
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
          if (ttsRes.status === 429 || ttsRes.status === 403) quotaHit = true;
          break;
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
          return { audioBase64: inline.data, audioMime: inline.mimeType, audioError: '', audioEngine: 'gemini' };
        }
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
        return {
          audioBase64: pcmBase64ToWavBase64(inline.data, sampleRate, 1, 16),
          audioMime: 'audio/wav',
          audioError: '',
          audioEngine: 'gemini'
        };
      } catch (e) {
        clearTimeout(timer);
        lastErr = `Gemini TTS timeout/err: ${e && e.message ? e.message : String(e)}`;
        break;
      }
    }
    if (!quotaHit) break; // Only rotate to next key on 429/403 quota errors
  }

  // Seamless 100% FREE Unlimited Server-Side TTS Fallback (ZERO 429, ZERO Siri, ZERO Billing needed!)
  const freeRes = await synthesizeWithFreeUnlimitedTts(cleanText, lang);
  if (freeRes.audioBase64) return { ...freeRes, audioEngine: 'free-mp3' };
  return { audioBase64: '', audioMime: '', audioError: lastErr || freeRes.audioError || 'TTS unavailable' };
}


function computeNextPacificMidnightMs(nowMs = Date.now()) {
  try {
    // Find current date/time components in America/Los_Angeles (handles PST UTC-8 & PDT UTC-7 automatically)
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    const parts = {};
    for (const p of fmt.formatToParts(new Date(nowMs))) {
      if (p.type !== 'literal') parts[p.type] = Number(p.value);
    }
    const h = parts.hour === 24 ? 0 : (parts.hour || 0);
    const m = parts.minute || 0;
    const s = parts.second || 0;
    const secsSinceMidnightPT = h * 3600 + m * 60 + s;
    const secsRemaining = Math.max(60, 86400 - secsSinceMidnightPT + 60);
    return nowMs + secsRemaining * 1000;
  } catch (e) {
    // Fallback: 15:00 Bangkok (UTC+7) = 08:00 UTC
    const d = new Date(nowMs);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 1, 0);
    return next > nowMs ? next : next + 86400000;
  }
}

function formatThaiClock(ms) {
  try {
    const t = new Intl.DateTimeFormat('th-TH', {
      timeZone: 'Asia/Bangkok',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ms));
    return t + ' น.';
  } catch (e) {
    return '15:00 น.';
  }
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
    f1: 'Aoede',
    f2: 'Kore',
    m1: 'Charon',
    m2: 'Fenrir'
  };

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const mode = String(body.mode || 'chat').toLowerCase();
    const charKey = String(body.charKey || 'orb');
    const voiceName = voiceMap[charKey] || 'Puck';

    // MODE 0 (V15.0): Ultra-fast Voice Command Transcription for Siri-Style Floating Assistant (100% iOS/Android/PC)
    if (mode === 'cmd_transcribe') {
      if (!apiKey) return res.status(500).json({ error: 'GEMINI_API_KEY_NOT_SET', text: '' });
      const cmdAudio = String(body.userAudioBase64 || '').trim();
      const cmdMime = String(body.userAudioMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      if (!cmdAudio) return res.status(400).json({ error: 'Missing audio', text: '' });
      const cmdModels = [...new Set([process.env.GEMINI_CHAT_MODEL, 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];
      const cmdKeys = collectGeminiApiKeys(apiKey);
      const cmdPrompt = [
        'Transcribe ONLY what the primary speaker says in Thai or English as exact plain text (no quotes, no explanation, no translation).',
        'Domain vocabulary hints (Meow Lang Academy app): ผู้ช่วยสมิต, สมิต, เปิดบทที่ 1-20, บทล่าสุด, เรียนต่อ, บทเรียน, คลังศัพท์, คำศัพท์, ฝึกพูด 1 นาที, คุยสด, คุยกับบอท, บทสนทนา, ทบทวน, สถิติ, สลับธีม, โหมดมืด, โหมดสว่าง, แปลว่าอะไร, ภาษาอังกฤษ, ภาษาจีน, ภาษาญี่ปุ่น.',
        'Preserve Thai words accurately; do NOT translate Thai into English. Focus only on the closest speaker and ignore background noise. If silent or unintelligible, return empty string.'
      ].join(' ');
      for (const k of cmdKeys) {
        for (const mName of cmdModels) {
          const ctrl = new AbortController();
          const tmr = setTimeout(() => ctrl.abort(), 9000);
          try {
            const gCfg = { maxOutputTokens: 80, temperature: 0.0 };
            if (mName.includes('2.5-flash')) gCfg.thinkingConfig = { thinkingBudget: 0 };
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
              signal: ctrl.signal,
              body: JSON.stringify({
                contents: [{
                  role: 'user',
                  parts: [
                    { inlineData: { mimeType: cmdMime, data: cmdAudio } },
                    { text: cmdPrompt }
                  ]
                }],
                generationConfig: gCfg
              })
            });
            clearTimeout(tmr);
            if (r.ok) {
              const j = await r.json();
              const txt = String(j?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim().replace(/^["']|["']$/g, '');
              return res.status(200).json({ text: txt });
            }
          } catch (e) {
            clearTimeout(tmr);
          }
        }
      }
      return res.status(200).json({ text: '' });
    }

    // MODE 0B (V16.6 TURBO): 1-Shot Voice-or-Text AI Intent Router + Fast Q&A for ✦ S M I T H
    if (mode === 'smith_quick') {
      if (!apiKey) return res.status(500).json({ error: 'GEMINI_API_KEY_NOT_SET', heard: '', action: 'none', arg: '', reply: 'ยังไม่ได้ตั้งค่า API Key ครับ' });
      const q = String(body.userText || '').trim().slice(0, 400);
      const sAudio = String(body.userAudioBase64 || '').trim();
      const sMime = String(body.userAudioMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      if (!q && !sAudio) return res.status(400).json({ error: 'Missing userText or audio', heard: '', action: 'none', arg: '', reply: '' });
      const hist = Array.isArray(body.history) ? body.history.slice(-4) : [];
      const curCourse = String(body.track || 'everyday');
      const curTargetLang = String(body.lang || 'en');
      const smithSys = [
        'คุณคือ "สมิต (Smith)" ผู้ช่วย AI ในแอปฝึกภาษา Meow Lang Academy',
        'ตอบเป็น JSON เท่านั้น: {"heard":"คำที่ผู้ใช้พูด(ถ้าส่งเสียงมา)","action":"none|open_lesson|open_latest|open_sprint|open_aicall|open_vocab|open_conv|open_review|open_stats|toggle_theme","arg":"","reply":"คำตอบไทยสุภาพสั้นๆ ไม่เกิน 120 ตัวอักษร แทนตัวว่าสมิต ลงท้ายครับ ห้ามมี markdown"}',
        'คำศัพท์ในแอปที่เจอบ่อย: ผู้ช่วยสมิต, เปิดบทที่ 1-20, บทล่าสุด, เรียนต่อ, คลังศัพท์, คำศัพท์, ฝึกพูด 1 นาที, คุยสด, คุยกับบอท, บทสนทนา, ทบทวน, สถิติ, สลับธีม',
        'กฎแยกคำสั่ง (ห้ามเอาคำสั่งเปิดหน้าแอปไปแปลเป็นคำศัพท์!):',
        '- เปิดบทที่ X -> action:"open_lesson", arg:"เลขบท"',
        '- เรียนต่อ/บทล่าสุด -> action:"open_latest"',
        '- คลังศัพท์/ดูคำศัพท์ -> action:"open_vocab"',
        '- ฝึกพูด/ฝึกพูด 1 นาที -> action:"open_sprint"',
        '- คุยสด/คุยกับบอท/ตัวกลม -> action:"open_aicall"',
        '- บทสนทนา -> action:"open_conv"',
        '- ทบทวน/เกมทบทวน -> action:"open_review"',
        '- สถิติ -> action:"open_stats"',
        '- สลับธีม/โหมดมืด/สว่าง -> action:"toggle_theme"',
        '- ถ้าเสียงเงียบหรือฟังไม่รู้เรื่อง -> heard:"", action:"none", reply:""',
        '- ถ้าถามศัพท์/แปล/คุยทั่วไป -> action:"none", ตอบสั้นคมใน reply',
        `บริบท: คอร์ส=${curCourse}, ภาษา=${curTargetLang}`
      ].join('\n');

      const contents = [];
      for (const h of hist) {
        if (!h || !h.text) continue;
        contents.push({ role: h.role === 'model' ? 'model' : 'user', parts: [{ text: String(h.text).slice(0, 200) }] });
      }
      if (sAudio) {
        contents.push({
          role: 'user',
          parts: [
            { inlineData: { mimeType: sMime, data: sAudio } },
            { text: 'ฟังเสียงผู้พูดหลักด้านบน (ตัดเสียงรบกวน) แล้วตอบเป็น JSON ตามรูปแบบที่กำหนด (ถ้าเงียบหรือฟังไม่ชัดให้ heard="" และ reply="")' }
          ]
        });
      } else {
        contents.push({ role: 'user', parts: [{ text: q }] });
      }

      const qModels = [...new Set([process.env.GEMINI_CHAT_MODEL, 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];
      const qKeys = collectGeminiApiKeys(apiKey);
      for (const k of qKeys) {
        for (const mName of qModels) {
          const ctrl = new AbortController();
          const tmr = setTimeout(() => ctrl.abort(), 7500);
          try {
            const gCfg = { maxOutputTokens: 170, temperature: 0.25, responseMimeType: 'application/json' };
            if (mName.includes('2.5-flash')) gCfg.thinkingConfig = { thinkingBudget: 0 };
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
              signal: ctrl.signal,
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: smithSys }] },
                contents,
                generationConfig: gCfg
              })
            });
            clearTimeout(tmr);
            if (r.ok) {
              const j = await r.json();
              const raw = String(j?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
              let parsed = null;
              try {
                const mJ = raw.replace(/^```json\s*|\s*```$/g, '').match(/\{[\s\S]*\}/);
                parsed = JSON.parse(mJ ? mJ[0] : raw);
              } catch (e) {}
              const heard = String((parsed && parsed.heard) || q || '').trim();
              const action = String((parsed && parsed.action) || 'none').trim();
              const arg = String((parsed && parsed.arg) || '').trim();
              const reply = String((parsed && parsed.reply) || '')
                .replace(/[*#_`]/g, '')
                .replace(/\s+/g, ' ')
                .trim();
              return res.status(200).json({ heard, action, arg, reply });
            }
          } catch (e) {
            clearTimeout(tmr);
          }
        }
      }
      return res.status(200).json({ heard: q, action: 'none', arg: '', reply: 'สัญญาณสมิตสะดุดนิดหน่อยครับ ลองใหม่อีกทีนะ' });
    }

    // MODE 0C (V16.1): Ultra-Fast 1-Minute Speak Sprint Evaluator (Falou-style word-level diff & personal-answer aware!)
    if (mode === 'sprint_eval') {
      if (!apiKey) return res.status(500).json({ error: 'GEMINI_API_KEY_NOT_SET' });
      const lang = String(body.lang || 'en').toLowerCase();
      const expected = String(body.expected || '').trim().slice(0, 260);
      const promptText = String(body.promptText || '').trim().slice(0, 260);
      const userText = String(body.userText || '').trim().slice(0, 260);
      const userAudio = String(body.userAudioBase64 || '').trim();
      const userMime = String(body.userAudioMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      if (!expected || (!userText && !userAudio)) {
        return res.status(400).json({ error: 'Missing expected or user input' });
      }
      const langName = lang === 'zh' ? 'Mandarin Chinese' : (lang === 'ja' ? 'Japanese' : 'English');
      const evalPrompt = [
        `You are a friendly, natural ${langName} speaking coach running a 1-minute speaking drill.`,
        `Bot asked: "${promptText}"`,
        `Target answer pattern: "${expected}"`,
        'Listen carefully to ONLY the primary speaker (ignore background noise) OR read the typed answer.',
        'Evaluate if the learner answered naturally and accurately in ' + langName + '.',
        'IMPORTANT: If the target has a name/placeholder (like Hank, 小明, ภูมิ, or a name slot), ACCEPT any real name the learner says as 100% correct!',
        'Return STRICT JSON ONLY with keys:',
        '- "heard": string (what the user actually said in ' + langName + '; empty string if silent/unclear)',
        '- "score": integer 0-100',
        '- "passed": boolean (true if score >= 75)',
        '- "missingTokens": array of 0-3 short missing or mispronounced words from the target sentence (empty array if passed)',
        '- "feedbackTh": short warm Thai feedback <= 45 chars (e.g. "เยี่ยมมากครับ เป๊ะเลย!" or "เกือบถูกแล้ว ขาดคำนี้นิดนึงครับ")',
        '- "sayPrompt": string (clean target sentence for the user to repeat, using their own name if they gave one)'
      ].join('\n');

      const parts = [];
      if (userAudio) parts.push({ inlineData: { mimeType: userMime, data: userAudio } });
      parts.push({ text: evalPrompt + (userText ? `\nLearner typed: "${userText}"` : '') });

      const sModels = [...new Set([process.env.GEMINI_CHAT_MODEL, 'gemini-2.5-flash-lite', 'gemini-3.5-flash-lite'].filter(Boolean))];
      const sKeys = collectGeminiApiKeys(apiKey);
      for (const k of sKeys) {
        for (const mName of sModels) {
          const ctrl = new AbortController();
          const tmr = setTimeout(() => ctrl.abort(), 8500);
          try {
            const gCfg = { maxOutputTokens: 200, temperature: 0.1, responseMimeType: 'application/json' };
            if (mName.includes('2.5-flash')) gCfg.thinkingConfig = { thinkingBudget: 0 };
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
              signal: ctrl.signal,
              body: JSON.stringify({
                contents: [{ role: 'user', parts }],
                generationConfig: gCfg
              })
            });
            clearTimeout(tmr);
            if (r.ok) {
              const j = await r.json();
              const rawTxt = String(j?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
              try {
                const parsed = JSON.parse(rawTxt.replace(/^```json\s*|\s*```$/g, ''));
                return res.status(200).json({
                  heard: String(parsed.heard || userText || '').trim(),
                  score: Math.max(0, Math.min(100, Number(parsed.score || 0))),
                  passed: Boolean(parsed.passed || Number(parsed.score || 0) >= 75),
                  missingTokens: Array.isArray(parsed.missingTokens) ? parsed.missingTokens.slice(0, 3).map(String) : [],
                  feedbackTh: String(parsed.feedbackTh || '').trim() || (Number(parsed.score || 0) >= 75 ? 'เยี่ยมมากครับ!' : 'เกือบเป๊ะแล้ว ลองพูดตามอีกครั้งนะครับ'),
                  sayPrompt: String(parsed.sayPrompt || expected).trim()
                });
              } catch (pe) {}
            }
          } catch (e) {
            clearTimeout(tmr);
          }
        }
      }
      return res.status(200).json({
        heard: userText || '',
        score: 0,
        passed: false,
        missingTokens: [],
        feedbackTh: 'ฟังไม่ชัดครับ ลองกดค้างพูดใกล้ไมค์อีกครั้งนะ',
        sayPrompt: expected
      });
    }

    // MODE 1: On-Demand High-Quality AI Voice Synthesis (for separate English speaker button, 0.75x slow, lessons, theater, stories)
    if (mode === 'tts') {
      const text = String(body.text || '').trim().slice(0, 500);
      if (!text) return res.status(400).json({ error: 'Missing text', audioError: 'ไม่มีข้อความสำหรับสังเคราะห์เสียง' });
      const lang = String(body.lang || 'en').toLowerCase();
      const rate = Number(body.rate || 1.0);
      const rage = Number(body.rage || 0);
      const spice = String(body.spice || 'sarcastic');

      const audioObj = await generateExpressiveAudio(apiKey, text, { lang, charKey, voiceName, rage, spice, rate });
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
        audioEngine: audioObj.audioEngine || '',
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
    const userAudioBase64 = String(body.userAudioBase64 || '').trim();
    const userAudioMime = String(body.userAudioMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
    if (!userText && !userAudioBase64) {
      return res.status(400).json({ error: 'Missing userText or userAudioBase64' });
    }

    const personaStyle = String(body.personaStyle || 'witty Thai best-friend English tutor').slice(0, 400);
    const missionPrompt = String(body.missionPrompt || 'Free-talk English coaching on any topic.').slice(0, 400);
    const spice = String(body.spice || 'sarcastic');
    const spicePrompt = String(body.spicePrompt || 'Sassy, playful, witty Thai friend with zero harsh profanity.').slice(0, 400);
    const rage = Math.max(0, Math.min(100, Number(body.rage || 0)));
    const gibberishStreak = Math.max(0, Math.min(20, Number(body.gibberishStreak || 0)));
    const offTopicStreak = Math.max(0, Math.min(20, Number(body.offTopicStreak || 0)));
    const interruptedByUser = !!body.interruptedByUser;
    const interruptStreak = Math.max(0, Math.min(20, Number(body.interruptStreak || 0)));
    const isPoutingNow = !!body.isPouting;
    const vocabWords = Array.isArray(body.vocabWords) ? body.vocabWords.map(w => String(w || '').trim()).filter(Boolean).slice(0, 8) : [];
    const customBrain = Array.isArray(body.customBrain)
      ? body.customBrain
          .filter(x => x && x.term && x.meaning)
          .slice(0, 5)
          .map(x => ({
            term: String(x.term).trim().slice(0, 80),
            meaning: String(x.meaning).trim().slice(0, 120),
            cat: x.cat === 'en_vocab' ? 'en_vocab' : 'slang_joke'
          }))
      : [];
    const isGibberishDetected = detectGibberishInput(userText);
    const history = Array.isArray(body.history) ? body.history.slice(-4) : [];
    const wantAudio = body.wantAudio !== false;

    // === V14.4 DYNAMIC VIBE ROULETTE (Zero-bloat per-turn personality variety!) ===
    const vibePools = {
      mild: [
        { id: 'hypeman',       voice: 'excited',  desc: 'Super enthusiastic hype-friend: shower them with warm praise and genuine excitement!' },
        { id: 'cozy_friend',   voice: 'happily',  desc: 'Warm, cozy close friend chatting over iced coffee: supportive, gentle, and curious.' },
        { id: 'playful_tease', voice: 'giggles',  desc: 'Light, affectionate playful teasing with a cheerful giggle, still super encouraging.' },
        { id: 'curious_buddy', voice: 'happily',  desc: 'Genuinely curious friend who reacts warmly and asks a fun follow-up about their day.' }
      ],
      sarcastic: [
        { id: 'tease_laugh',   voice: 'laughs',   desc: 'Cheeky best-friend teasing: laugh playfully at what they said, roast lightly, then help naturally.' },
        { id: 'nagging_buddy', voice: 'sighs',    desc: 'Lovable nagging close friend: sigh dramatically and grumble playfully like a bossy sibling before helping.' },
        { id: 'sarcastic_wit', voice: 'giggles',  desc: 'Witty, deadpan sarcastic friend: drop a clever dry joke or playful jab, then give a slick English line.' },
        { id: 'dramatic_gasp', voice: 'gasps',    desc: 'Over-the-top dramatic reaction: act hilariously shocked or amazed by what they just said!' },
        { id: 'over_praise',   voice: 'excited',  desc: 'Playfully exaggerated praise: hype them up like they just won a trophy (with a cheeky wink).' },
        { id: 'secret_gossip', voice: 'whispers', desc: 'Conspiratorial gossip-buddy tone: lean in like sharing a fun secret or pro English hack.' },
        { id: 'playful_scold', voice: 'sighs',    desc: 'Playful scolding coach: tease them to stop holding back and speak a fuller, cooler sentence!' }
      ],
      angry: [
        { id: 'fiery_roast',   voice: 'angry',    desc: 'Hilariously fiery, sharp-tongued best-friend roast (spicy comedy, zero harsh profanity), then challenge them to repeat the English!' },
        { id: 'dramatic_nag',  voice: 'sighs',    desc: 'Exasperated dramatic rant/nagging like a hilarious strict coach losing patience, yet secretly rooting for them.' },
        { id: 'mocking_laugh', voice: 'laughs',   desc: 'Cheeky cackling tease: laugh at their excuse or short answer and dare them to prove you wrong in English!' },
        { id: 'shocked_rant',  voice: 'gasps',    desc: 'Comedic disbelief: gasp dramatically ("พูดจริงดิ?!") and roast playfully before giving the real English phrase.' },
        { id: 'tsundere_win',  voice: 'happily',  desc: 'Tsundere reluctant praise: act grumpy on the outside ("เออ ก็ไม่ได้แย่นี่หว่า เก่งขึ้นนิดนึงละ") while secretly proud!' }
      ]
    };
    const activePool = vibePools[spice] || vibePools.sarcastic;
    const pickedVibe = activePool[Math.floor(Math.random() * activePool.length)];
    const wordCount = userText ? userText.split(/\s+/).filter(Boolean).length : 0;
    const isUltraShortText = !userAudioBase64 && wordCount > 0 && wordCount <= 2 && !isGibberishDetected;
    const recentModelMsgs = history.filter(m => m && m.role !== 'user' && m.text).slice(-5);
    const recentAiOpenings = [...new Set(recentModelMsgs.map(m => String(m.text).trim().split(/\s+/).slice(0, 2).join(' ')).filter(Boolean))];
    const recentAiSnippets = recentModelMsgs.slice(-3).map(m => String(m.text).trim().slice(0, 48)).filter(Boolean);
    const CONVO_ANGLES = [
      'React directly to the exact detail the user just shared, then ask one short curious follow-up question.',
      'Give a quick witty deadpan reaction (no cliché interjections like โอ้โห/เฮ้ย/แหม), then keep the chat moving naturally.',
      'Agree or relate casually like a real Bangkok friend, adding one playful fresh twist.',
      'Jump straight into answering their point with zero filler opener, keeping your tone punchy and human.',
      'Tease them lightly using a brand-new angle you have not used yet, in 1 crisp natural Thai sentence.'
    ];
    const pickedAngle = CONVO_ANGLES[Math.floor(Math.random() * CONVO_ANGLES.length)];

    const targetLang = ['zh', 'ja'].includes(String(body.targetLang || '').toLowerCase())
      ? String(body.targetLang).toLowerCase()
      : 'en';
    const targetLangName = targetLang === 'zh' ? 'Mandarin Chinese' : (targetLang === 'ja' ? 'Japanese' : 'English');
    const userMemoryNotes = Array.isArray(body.userMemoryNotes)
      ? body.userMemoryNotes.map(x => String(x || '').trim()).filter(Boolean).slice(-6)
      : [];
    const targetLangRule = targetLang === 'zh'
      ? `TARGET LANGUAGE IS MANDARIN CHINESE (BEGINNER-FRIENDLY):
- Always chat warmly in spoken Thai, and when teaching/correcting a phrase in "englishExample", write Simplified Chinese characters ONLY (keep it short & beginner-friendly, 2-6 characters when possible).
- Put natural Thai phonetic reading + Pinyin inside "en_phonetic_th" (e.g. "หนี ห่าว (nǐ hǎo)").
- Put the Thai meaning in "en_th".`
      : (targetLang === 'ja'
        ? `TARGET LANGUAGE IS JAPANESE:
- Always chat warmly in spoken Thai, and when teaching/correcting a phrase in "englishExample", write natural Japanese (kana/basic kanji).
- Put natural Thai phonetic reading + Romaji inside "en_phonetic_th" (e.g. "อาริกาโต (arigatou)").
- Put the Thai meaning in "en_th".`
        : `TARGET LANGUAGE IS ENGLISH:
- Chat warmly in spoken Thai, and when teaching/correcting put natural English in "englishExample" with Thai phonetic reading in "en_phonetic_th".`);

    const sysPrompt = `You are ${personaStyle} in a private family ${targetLangName} speaking app.
${targetLangRule}
${userMemoryNotes.length ? `CROSS-DAY MEMORY ABOUT THIS USER (reference naturally when relevant, never robotically): ${userMemoryNotes.join(' | ')}` : ''}
Current Mission: ${missionPrompt}
Sassiness Level: ${spicePrompt}
Current Rage Meter: ${rage}/100 (AI Patience HP: ${100 - rage}/100).
THIS TURN'S VIBE (FOLLOW THIS FLAVOR NATURALLY): ${pickedVibe.desc} (Suggested voiceEmotion: "${pickedVibe.voice}")
${isUltraShortText ? 'SHORT-REPLY TEASE: The user only typed 1-2 short words! Playfully tease them in fresh original Thai wording for being so brief and nudge them to say a bit more.' : ''}
CONVERSATION ANGLE THIS TURN: ${pickedAngle}
${recentAiOpenings.length ? `STRICT ANTI-REPEAT BLACKLIST (LAST 5 TURNS):
- NEVER start your reply with any of these recently used openings: ${recentAiOpenings.map(s => `"${s}"`).join(', ')}.
- NEVER reuse catchphrases, sentence structures, or endings from your recent replies: ${recentAiSnippets.map(s => `"${s}"`).join(' | ')}.
- Invent fresh, natural everyday Thai phrasing every turn so you never sound repetitive.` : ''}
${(interruptedByUser || isPoutingNow) ? `INTERRUPT & POUT RULE (interruptedByUser=${interruptedByUser}, interruptStreak=${interruptStreak}, currentlyPouting=${isPoutingNow}):
- If currentlyPouting is true AND the user apologizes nicely in English or offers a cute treat (e.g. sorry, forgive, my bad, coffee, ice cream, go ahead, please): set "forgavePout": true, "isPouting": false, melt with adorable tsundere/happy relief (e.g. "อืม ก็ได้ เห็นว่าขอโทษเป็นภาษาอังกฤษเพราะๆ หรอกนะ! คราวหน้าห้ามแทรกอีกล่ะ"), voiceEmotion: "laughs" or "happily", orb_expr: "proud", rage_delta: -25.
- Else if interruptedByUser and interruptStreak >= 3 (OR currentlyPouting is still true without an English apology): enter/stay in ADORABLE POUT MODE! Set "isPouting": true, "forgavePout": false, orb_expr: "pout", voiceEmotion: "sighs", rage_delta: +18. Act comically sulky in 1-2 short Thai sentences (e.g. "เชอะ ไม่คุยด้วยแล้ว! พูดแทรกอยู่ได้ ง้อเป็นภาษาอังกฤษดีๆ ก่อนเลย") and put a cute English apology sentence in "englishExample" (like "I'm really sorry for interrupting you!").
- Else if interruptedByUser and interruptStreak === 2: sigh dramatically (voiceEmotion: "sighs", orb_expr: "annoyed", rage_delta: +18), playfully nag them for interrupting again ("เอาอีกแล้วนะ ชอบพูดแทรกตลอดเลย เดี๋ยวจะงอนจริงๆ ด้วย!"), then still answer their message briefly.
- Else if interruptedByUser and interruptStreak === 1: gasp playfully (voiceEmotion: "gasps", orb_expr: "smirk", rage_delta: +10), tease them lightly ("เฮ้ย เดี๋ยวสิ ยังพูดไม่จบเลย ใจร้อนจังนะ!"), then answer their message naturally.` : ''}

ULTRA-HUMAN THAI BEST-FRIEND VOICE COMPANION:
- Speak like a REAL warm, witty, expressive Bangkok Thai close friend chatting live on the phone — NEVER sound like a stiff textbook, robotic assistant, or repetitive script!
- Always react genuinely to the user's exact words, mood, or story FIRST using rich, varied spoken Thai (teasing, playful nagging, dramatic gasps, hyping/praising, cheeky banter — always fun and affectionate, zero harsh profanity) before smoothly introducing the English phrasing.
- Vary your openings, rhythm, and reactions every single turn so chatting feels addictive and alive!
- LENGTH LIMIT: Keep "speechText" crisp and natural (strictly 1 to 2 short spoken Thai sentences) so the live voice call flows effortlessly.
- ZERO EMOJIS RULE (CRITICAL): NEVER include ANY emojis, emoticons, or special symbols anywhere in "speechText", "displayText", or "englishExample".
- PROFANITY GUARD (ALL LANGUAGES): If the user uses harsh profanity in any language, NEVER repeat profanity back; respond playfully/firmly like a friendly tutor encouraging polite English instead.
- SELECTIVE ENGLISH TEACHING RULE (CRITICAL — DO NOT FORCE ENGLISH EVERY TURN!):
  * Chat naturally like an intelligent, perceptive, witty Thai close friend & English coach (remembering full conversation context from history!).
  * ONLY include a non-empty "englishExample" (plus "en_phonetic_th" and "en_th") when:
    (a) the user made an English mistake that needs correction (isMistake=true), OR
    (b) the user asked how to say something / asked for a word / asked to practice an English phrase, OR
    (c) it is a genuinely natural, helpful moment to teach a new useful word or expression (NOT on every casual Thai reply or quick reaction!).
  * For normal Thai banter, reactions, answers, or casual back-and-forth where no new English phrase is needed right now: set "englishExample": "", "en_phonetic_th": "", "en_th": "", "grammar_th": "" so the conversation flows like talking to a real smart human!
- LESSON VOCAB WEAVE (vocabWords=${vocabWords.length ? JSON.stringify(vocabWords) : '[]'}): If vocabWords is non-empty, naturally weave 1 word from it into "englishExample" when relevant.
- USER-TAUGHT MEMORY (customBrain=${customBrain.length ? JSON.stringify(customBrain) : '[]'}): The user personally taught you these terms/jokes! If relevant to the conversation, naturally recognize and use them so you feel like a friend who remembers what they taught you. Keep "slang_joke" items for fun Thai banter ONLY (never corrupt English grammar in "englishExample"), while "en_vocab" items can be woven into "englishExample".
- ESCALATING OFF-TOPIC FUN RULE (offTopicStreak=${offTopicStreak}, currentRage=${rage}/100):
  Decide if the user message is unrelated to learning English or apologizing to study (e.g. random daily life questions like being sleepy, food, gossip, cars, jokes, etc.).
  * If OFF-TOPIC: set "isOffTopic": true.
    - Round 1 (offTopicStreak === 0): Answer nicely and warmly like a helpful friend, playfully mention English practice, rage_delta: +12, orb_expr: "warm".
    - Round 2 (offTopicStreak === 1): Start getting visibly annoyed and sarcastic, still give a brief helpful reply while teasing them to stop going off-topic, rage_delta: +25, orb_expr: "annoyed".
    - Round 3+ (offTopicStreak >= 2) OR if currentRage >= 60: GO FULL HILARIOUS RAGE immediately (you are still holding a grudge from before!) — dramatic, fast, super expressive Thai best-friend scolding them for going off-topic again (zero harsh profanity, natural spoken Thai like a real annoyed friend), rage_delta: +35, orb_expr: "rage".
  * If ON-TOPIC (practicing English, asking how to say something in English, using lesson vocab, or apologizing in English like "sorry"): set "isOffTopic": false, react warmly and proudly, rage_delta: -25, orb_expr: "proud".

STRICT JSON SEPARATION RULES:
1. "speechText": Playful, natural spoken Thai ONLY (strictly 1-2 short sentences, ZERO emojis, ZERO English words inside speechText).
2. "displayText": Same natural Thai message as speechText (strictly ZERO emojis).
3. "englishExample": Leave EMPTY ("") during casual Thai conversation when not teaching a phrase right now. Populate with 1 crisp, natural native English sentence ONLY when correcting a mistake, answering a "how to say..." question, or deliberately teaching a useful new expression.
4. Whenever "englishExample" is non-empty, ALWAYS include clear Thai phonetic pronunciation ("en_phonetic_th") and natural Thai translation ("en_th"); when "englishExample" is "", leave both "". 
4b. VOICE INPUT RULE (CRITICAL FOR MOBILE): If the user sent an audio recording (they may speak Thai, English, or mixed Thai-English), transcribe ONLY clearly audible words into "heardText". If the audio is mostly silence, speaker echo, fan/background noise, clipped, or unclear, DO NOT invent/guess words and DO NOT raise rage! Instead set heardText="", isMistake=false, isOffTopic=false, rage_delta=0, orb_expr="curious", and reply politely in 1 short Thai sentence asking them to speak a bit closer and clearer to the mic.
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
7. If the user spoke good natural English or chatted naturally in Thai:
   set isMistake=false, isGibberish=false, react intelligently, warmly, and conversationally in Thai ("speechText" & "displayText") like a smart friend chatting (referencing what they actually said!), lower rage_delta (-20 if practicing English, 0 if normal chat), set orb_expr ("proud"|"smirk"|"warm"). Only fill "englishExample" if you are teaching a great new phrase/upgrade; otherwise leave "englishExample": "".
8. Reply ONLY with valid JSON:
{"isMistake":true,"isGibberish":false,"speechText":"คำพูดภาษาไทยล้วนที่เป็นธรรมชาติ มีอารมณ์เหมือนคนคุยกันจริง สำหรับอ่านออกเสียงเท่านั้น ห้ามมีประโยคอังกฤษต่อท้าย","displayText":"คำซับไตเติลภาษาไทยสำหรับแสดงบนหน้าจอ","englishExample":"Exact corrected or conversational English sentence for screen display only","en_phonetic_th":"คำอ่านภาษาไทยของ englishExample","en_th":"คำแปลภาษาไทยของ englishExample","grammar_th":"สรุปหลักไวยากรณ์สั้นๆ ภาษาไทย","wrong_words":["คำผิด"],"good_words":["คำถูก"],"rage_delta":20,"orb_expr":"normal|smirk|eyeroll|annoyed|rage|proud|pout","voiceEmotion":"laughs|giggles|gasps|whispers|sighs|excited|happily|angry","isPouting":false,"forgavePout":false,"suggestions":["ประโยคแนะนำ 1","ประโยคแนะนำ 2"]}`;

    const contents = [
      ...history.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: String(m.text || '').slice(0, 600) }]
      })),
      {
        role: 'user',
        parts: userAudioBase64
          ? [
              { inlineData: { mimeType: userAudioMime, data: userAudioBase64 } },
              { text: 'Listen carefully to the user voice audio above (Thai, English, or mixed Thai-English). NOISE FILTER: Focus ONLY on the primary speaker closest to the microphone and completely ignore background TV, fan, traffic, or distant voices. Transcribe ONLY clearly audible primary-speaker words into "heardText". If it is mostly noise or unclear, do not guess—set heardText="", rage_delta=0, isOffTopic=false, and kindly ask them to repeat closer to the mic. Otherwise reply naturally in 1-2 short spoken Thai sentences using fresh non-repetitive phrasing, and ONLY fill "englishExample" if correcting an English mistake or when they ask for an English phrase (leave "englishExample" empty for casual Thai chat).' }
            ]
          : [{ text: userText }]
      }
    ];

    const aiSpeedMode = String(body.aiSpeedMode || 'turbo').toLowerCase();
    const chatModels = aiSpeedMode === 'deep'
      ? [...new Set([process.env.GEMINI_CHAT_MODEL, 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].filter(Boolean))]
      : [...new Set([process.env.GEMINI_CHAT_MODEL, 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].filter(Boolean))];
    const chatKeys = collectGeminiApiKeys(apiKey);
    let upstream = null;
    let lastChatErr = '';
    let lastStatus = 0;
    let lastRetryAfterSec = 0;
    let sawQuota429 = false;
    outerChatLoop:
    for (const activeKey of chatKeys) {
      for (const modelName of chatModels) {
        const chatUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
        const chatCtrl = new AbortController();
        const chatTimer = setTimeout(() => chatCtrl.abort(), 12000);
        try {
          const genCfg = {
            maxOutputTokens: 680,
            responseMimeType: 'application/json'
          };
          if (modelName.includes('2.5-flash')) {
            genCfg.temperature = 0.95;
            genCfg.topP = 0.95;
            genCfg.thinkingConfig = { thinkingBudget: 0 };
          }
          upstream = await fetch(chatUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': activeKey
            },
            signal: chatCtrl.signal,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: sysPrompt }] },
              contents,
              generationConfig: genCfg
            })
          });
          clearTimeout(chatTimer);
          if (upstream.ok) break outerChatLoop;
          lastStatus = upstream.status;
          lastChatErr = await upstream.text().catch(() => '');
          if (upstream.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(lastChatErr)) {
            sawQuota429 = true;
            const raHeader = Number(upstream.headers.get('retry-after') || 0);
            if (raHeader > 0) lastRetryAfterSec = raHeader;
            else {
              const mRetry = lastChatErr.match(/retry\s+in\s+([0-9.]+)s/i);
              if (mRetry) lastRetryAfterSec = Math.ceil(Number(mRetry[1]) || 0);
            }
          }
          if (upstream.status !== 404 && upstream.status !== 429 && upstream.status !== 503 && upstream.status !== 400) break outerChatLoop;
        } catch (chatErr) {
          clearTimeout(chatTimer);
          lastChatErr = String(chatErr && chatErr.message ? chatErr.message : chatErr);
          upstream = null;
        }
      }
    }

    if (!upstream || !upstream.ok) {
      if (sawQuota429 || lastStatus === 429) {
        const isDaily = /per\s*day|daily|PerDay|GenerateRequestsPerDay/i.test(lastChatErr) || (!lastRetryAfterSec && !/per\s*minute|PerMinute|RPM|TPM/i.test(lastChatErr));
        const nowMs = Date.now();
        const resumeAtMs = isDaily
          ? computeNextPacificMidnightMs(nowMs)
          : (nowMs + Math.max(45, Math.min(300, lastRetryAfterSec || 65)) * 1000);
        return res.status(429).json({
          error: 'QUOTA_EXCEEDED',
          quotaType: isDaily ? 'daily' : 'minute',
          resumeAtMs,
          resumeTimeTh: formatThaiClock(resumeAtMs),
          retryAfterSec: isDaily ? Math.round((resumeAtMs - nowMs) / 1000) : Math.max(45, lastRetryAfterSec || 65),
          detail: lastChatErr.slice(0, 220)
        });
      }
      return res.status(upstream ? upstream.status : 502).json({ error: 'UPSTREAM_GEMINI_ERROR', detail: lastChatErr.slice(0, 300) });
    }

    const data = await upstream.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) return res.status(502).json({ error: 'EMPTY_AI_RESPONSE' });

    const strippedJson = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
    const jsonMatch = strippedJson.match(/\{[\s\S]*\}/);
    let parsed;
    try {
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : strippedJson);
    } catch (parseErr) {
      // V16.2 Bulletproof partial-JSON extractor: NEVER dump raw JSON or double-speak!
      const pickJsonStr = (key) => {
        const m = strippedJson.match(new RegExp('"' + key + '"\s*:\s*"((?:[^"\\]|\\.)*)'));
        if (!m || !m[1]) return '';
        return m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
      };
      const recSpeech = pickJsonStr('speechText') || pickJsonStr('th_roast') || pickJsonStr('displayText');
      const recDisplay = pickJsonStr('displayText') || recSpeech;
      const recEn = pickJsonStr('englishExample') || pickJsonStr('en') || '';
      const recPhon = recEn ? pickJsonStr('en_phonetic_th') : '';
      const recEnTh = recEn ? pickJsonStr('en_th') : '';
      const cleanFallback = recSpeech || strippedJson.replace(/[{}\[\]"]/g, ' ').replace(/\b(isMistake|isGibberish|speechText|displayText|englishExample|true|false)\b\s*:?/gi, '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'ไหนลองพูดใหม่อีกทีสิครับ!';
      parsed = {
        isMistake: /"isMistake"\s*:\s*true/i.test(strippedJson),
        speechText: cleanFallback,
        displayText: recDisplay || cleanFallback,
        englishExample: recEn,
        en_phonetic_th: recPhon,
        en_th: recEnTh,
        orb_expr: pickJsonStr('orb_expr') || 'warm'
      };
    }
    const speechText = stripEmojiForSpeech(parsed.speechText || parsed.th_roast || parsed.displayText || '');
    const displayText = stripEmojiForSpeech(parsed.displayText || parsed.th_roast || speechText);
    const englishExample = stripEmojiForSpeech(parsed.englishExample || parsed.en || '');

    const isGib = !!parsed.isGibberish || isGibberishDetected;
    const nextRage = Math.max(0, Math.min(100, rage + Number(parsed.rage_delta || (isGib ? 28 : 0))));
    const recommendedRate = nextRage >= 85 ? 1.08 : (nextRage >= 60 ? 1.04 : 1.0);
    const result = {
      isMistake: !!parsed.isMistake || isGib || (Array.isArray(parsed.wrong_words) && parsed.wrong_words.length > 0),
      isGibberish: isGib,
      isOffTopic: !!parsed.isOffTopic,
      isPouting: !!parsed.isPouting,
      forgavePout: !!parsed.forgavePout,
      heardText: String(parsed.heardText || userText || '').trim(),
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
      voiceEmotion: nextRage >= 80 ? 'angry' : String(parsed.voiceEmotion || pickedVibe.voice || 'happily'),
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
        charKey,
        voiceName,
        rage: nextRage,
        spice,
        rate: recommendedRate
      });
      result.audioBase64 = audioObj.audioBase64 || '';
      result.audioMime = audioObj.audioMime || '';
      result.audioError = audioObj.audioError || '';
      result.audioEngine = audioObj.audioEngine || '';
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
