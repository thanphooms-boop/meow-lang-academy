// Vercel Serverless Function: /api/tts (V12.7 Expressive ElevenLabs v3 Emotion Engine + 5-Tier Human Voice)
// Tier 1: ElevenLabs (eleven_v3 for Thai with real emotion tags, eleven_flash_v2_5 for fast English)
// Tier 2: Microsoft Azure Speech F0 (AZURE_SPEECH_KEY + AZURE_SPEECH_REGION)
// Tier 3: Gemini Native Human TTS (GEMINI_API_KEY, GEMINI_API_KEY_2, GEMINI_API_KEY_3)
// Tier 4: Microsoft Edge TTS (msedge-tts, safely lazy-loaded)
// Tier 5: Free Unlimited MP3 Fallback (translate.googleapis.com -> translate.google.com)

function stripEmojis(str) {
  return String(str || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const _TTS_MEM_CACHE = new Map();
function ttsCacheGet(key) {
  if (!_TTS_MEM_CACHE.has(key)) return null;
  const val = _TTS_MEM_CACHE.get(key);
  _TTS_MEM_CACHE.delete(key);
  _TTS_MEM_CACHE.set(key, val);
  return val;
}
function ttsCacheSet(key, val) {
  if (_TTS_MEM_CACHE.size >= 100) {
    const oldest = _TTS_MEM_CACHE.keys().next().value;
    _TTS_MEM_CACHE.delete(oldest);
  }
  _TTS_MEM_CACHE.set(key, val);
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getElevenEmotionTag(mood, rage) {
  const m = String(mood || '').toLowerCase();
  const r = Number(rage || 0);
  if (m === 'rage' || m === 'angry' || r >= 80) return '[angry] ';
  if (m === 'laughs' || m === 'laugh' || m === 'tease_laugh') return '[laughs] ';
  if (m === 'giggles' || m === 'chuckles' || m === 'smirk') return '[giggles] ';
  if (m === 'gasps' || m === 'shocked' || m === 'surprised') return '[gasps] ';
  if (m === 'whispers' || m === 'whisper') return '[whispers] ';
  if (m === 'annoyed' || m === 'eyeroll' || m === 'sighs' || m === 'sleep' || m === 'nap' || r >= 55) return '[sighs] ';
  if (m === 'excited' || m === 'proud') return '[excited] ';
  if (m === 'playful' || m === 'warm' || m === 'gentle' || m === 'happily') return '[happily] ';
  return '';
}

function collectGeminiKeys() {
  const raw = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GOOGLE_API_KEY
  ];
  const seen = new Set();
  const out = [];
  for (const k of raw) {
    const clean = String(k || '').trim();
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  }
  return out;
}

function pcmToWavBuffer(pcmBuf, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

function splitChunks(text, maxLen = 170) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > 0 && chunks.length < 6) {
    if (rest.length <= maxLen) { chunks.push(rest); break; }
    let cut = -1;
    for (const sep of ['! ', '? ', '. ', ', ', ' ', '!', '?', '.', ',']) {
      const idx = rest.lastIndexOf(sep, maxLen);
      if (idx > 40) { cut = idx + sep.length; break; }
    }
    if (cut === -1) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return chunks.filter(Boolean);
}

// Tier 1: ElevenLabs Studio Human Voice
// - Thai MUST use eleven_v3 (70+ languages + native inline emotion audio tags like [angry], [sighs], [excited], [happily]!)
// - English uses ultra-fast eleven_flash_v2_5 (2x free quota & ~100ms), or eleven_v3 when high emotion/rage!
// - Active Free Tier premade voices: Male = George (JBFqnCBsd6RMkjVDRZzb), Female = Sarah (EXAVITQu4vr4xnSDxMaL)
async function tryElevenLabs(cleanText, lang, isMale, mood, rage, debugLog) {
  const key = String(process.env.ELEVENLABS_API_KEY || '').trim();
  if (!key) { debugLog.push('el:no_key'); return null; }

  const voiceId = isMale
    ? String(process.env.ELEVENLABS_MALE_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb').trim()
    : String(process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL').trim();

  const tag = getElevenEmotionTag(mood, rage);
  const taggedText = tag ? (tag + cleanText) : cleanText;
  const isDramatic = String(mood || '').toLowerCase() === 'rage' || Number(rage || 0) >= 75;

  const attempts = lang === 'th'
    ? [
        { model_id: 'eleven_v3', qs: 'output_format=mp3_44100_64', payload: { text: taggedText, model_id: 'eleven_v3', language_code: 'th', voice_settings: { stability: 0.5 } } },
        { model_id: 'eleven_v3', qs: 'output_format=mp3_44100_64', payload: { text: cleanText, model_id: 'eleven_v3', language_code: 'th' } }
      ]
    : isDramatic
    ? [
        { model_id: 'eleven_v3', qs: 'output_format=mp3_44100_64', payload: { text: taggedText, model_id: 'eleven_v3', voice_settings: { stability: 0.5 } } },
        { model_id: 'eleven_flash_v2_5', qs: 'output_format=mp3_44100_64&optimize_streaming_latency=3', payload: { text: cleanText, model_id: 'eleven_flash_v2_5', voice_settings: { stability: 0.48, similarity_boost: 0.82 } } }
      ]
    : [
        { model_id: 'eleven_flash_v2_5', qs: 'output_format=mp3_44100_64&optimize_streaming_latency=3', payload: { text: cleanText, model_id: 'eleven_flash_v2_5', voice_settings: { stability: 0.55, similarity_boost: 0.82, speed: 0.95 } } },
        { model_id: 'eleven_flash_v2_5', qs: 'output_format=mp3_44100_64', payload: { text: cleanText, model_id: 'eleven_flash_v2_5', voice_settings: { stability: 0.55, similarity_boost: 0.80 } } },
        { model_id: 'eleven_v3', qs: 'output_format=mp3_44100_64', payload: { text: taggedText, model_id: 'eleven_v3', voice_settings: { stability: 0.5 } } }
      ];

  for (const att of attempts) {
    for (let retry = 0; retry < 2; retry++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 7500);
      try {
        const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?${att.qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
        signal: ctrl.signal,
        body: JSON.stringify(att.payload)
      });
      clearTimeout(t);
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 256) {
          debugLog.push(`el:${att.model_id}:ok`);
          return { buf, mime: 'audio/mpeg', engine: `elevenlabs-${att.model_id}`, voice: voiceId };
        }
        debugLog.push(`el:${att.model_id}:empty`);
      } else {
        const errTxt = (await r.text().catch(() => '')).replace(/[\r\n]+/g, ' ').slice(0, 90);
        const isQuota = /quota_exceeded|exceeds your quota|character limit/i.test(errTxt) || r.status === 429;
        debugLog.push(`el:${att.model_id}:${isQuota ? 'quota_exceeded' : 'http' + r.status}:${errTxt}`);
        if (r.status === 401 || r.status === 403 || r.status === 429) return null;
        if (r.status >= 500 && retry === 0) { await new Promise(w => setTimeout(w, 160)); continue; }
        break;
      }
      } catch (e) {
        clearTimeout(t);
        debugLog.push(`el:${att.model_id}:err:${String(e && e.name ? e.name : 'fail')}`);
        if (retry === 0) { await new Promise(w => setTimeout(w, 160)); continue; }
      }
    }
  }
  return null;
}

// Tier 2: Microsoft Azure Speech F0 (500,000 chars/mo FREE)
async function tryAzureSpeech(cleanText, lang, rateStr, isMale, debugLog) {
  const key = String(process.env.AZURE_SPEECH_KEY || '').trim();
  if (!key) return null;
  const region = String(process.env.AZURE_SPEECH_REGION || 'southeastasia').trim();
  const voiceName = lang === 'th'
    ? (isMale ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural')
    : lang === 'zh'
    ? (isMale ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural')
    : lang === 'ja'
    ? (isMale ? 'ja-JP-KeitaNeural' : 'ja-JP-NanamiNeural')
    : (isMale ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural');
  const xmlLang = lang === 'th' ? 'th-TH' : (lang === 'zh' ? 'zh-CN' : (lang === 'ja' ? 'ja-JP' : 'en-US'));
  const ssml = `<speak version='1.0' xml:lang='${xmlLang}'><voice name='${voiceName}'><prosody rate='${rateStr}'>${escapeXml(cleanText)}</prosody></voice></speak>`;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4800);
  try {
    const r = await fetch(`https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'MeowLangAcademy/12.7'
      },
      signal: ctrl.signal,
      body: ssml
    });
    clearTimeout(t);
    if (!r.ok) { debugLog.push(`az:http${r.status}`); return null; }
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length > 256 ? { buf, mime: 'audio/mpeg', engine: 'azure', voice: voiceName } : null;
  } catch (e) {
    clearTimeout(t);
    debugLog.push('az:err');
    return null;
  }
}

// Tier 3: Gemini Native Human TTS (Multi-key free rotation: GEMINI_API_KEY, _2, _3)
async function tryGeminiTts(cleanText, lang, isMale, mood, rage, debugLog) {
  const keys = collectGeminiKeys();
  if (!keys.length) { debugLog.push('gem:no_key'); return null; }
  const model = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const voiceName = isMale ? 'Charon' : 'Aoede';
  const isAngry = String(mood || '').toLowerCase() === 'rage' || Number(rage || 0) >= 75;
  const isTease = String(mood || '').toLowerCase() === 'eyeroll' || String(mood || '').toLowerCase() === 'annoyed';
  const prompt = lang === 'th'
    ? (isAngry
      ? `Speak like a real Thai best friend exploding in hilarious exasperation on a phone call, super expressive and animated, NOT robotic: ${cleanText}`
      : isTease
      ? `Speak like a real witty Thai friend sighing playfully and teasing on a voice call, natural Bangkok cadence: ${cleanText}`
      : `Speak like a real warm friendly Thai person talking naturally on a phone call with authentic Bangkok Thai cadence and a smile: ${cleanText}`)
    : (isAngry
      ? `Speak with hilarious exasperated emotion like a close friend teasing: ${cleanText}`
      : `Speak naturally and warmly like a native speaker: ${cleanText}`);

  for (const k of keys) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
        signal: ctrl.signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } }
          }
        })
      });
      clearTimeout(t);
      if (!r.ok) {
        debugLog.push(`gem:http${r.status}`);
        if (r.status === 429 || r.status === 403) continue;
        break;
      }
      const data = await r.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const inline = parts.find(p => p.inlineData && p.inlineData.data)?.inlineData;
      if (!inline || !inline.data) { debugLog.push('gem:empty'); continue; }
      const mime = String(inline.mimeType || '').toLowerCase();
      const rawBuf = Buffer.from(inline.data, 'base64');
      if (mime.includes('wav') || mime.includes('mp3') || mime.includes('mpeg')) {
        return { buf: rawBuf, mime: inline.mimeType, engine: 'gemini', voice: voiceName };
      }
      const rateMatch = mime.match(/rate=(\d+)/);
      const sr = rateMatch ? Number(rateMatch[1]) : 24000;
      return { buf: pcmToWavBuffer(rawBuf, sr, 1, 16), mime: 'audio/wav', engine: 'gemini', voice: voiceName };
    } catch (e) {
      clearTimeout(t);
      debugLog.push(`gem:${String(e && e.name ? e.name : 'err')}`);
    }
  }
  return null;
}

// Tier 4: Microsoft Edge TTS (safely lazy-loaded so missing/ESM never crashes endpoint!)
async function tryEdgeTts(cleanText, voice, rateStr, debugLog) {
  let MsEdgeTTS, OUTPUT_FORMAT;
  try {
    const mod = require('msedge-tts');
    MsEdgeTTS = mod.MsEdgeTTS;
    OUTPUT_FORMAT = mod.OUTPUT_FORMAT;
  } catch (e) {
    return null;
  }
  if (!MsEdgeTTS || !OUTPUT_FORMAT) return null;

  try {
    const tts = new MsEdgeTTS();
    await Promise.race([
      tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Edge metadata timeout')), 1400))
    ]);

    const buf = await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, outBuf) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err); else resolve(outBuf);
      };
      const timer = setTimeout(() => done(new Error('Edge timeout')), 1700);
      try {
        const result = tts.toStream(cleanText, { rate: rateStr });
        const stream = (result && result.audioStream) ? result.audioStream : result;
        const chunks = [];
        const fin = () => {
          const b = Buffer.concat(chunks);
          if (b.length < 128) return done(new Error('Empty stream'));
          done(null, b);
        };
        stream.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        stream.on('end', fin);
        stream.on('close', fin);
        stream.on('error', err => done(err || new Error('Edge stream err')));
      } catch (err) {
        done(err);
      }
    });
    return buf ? { buf, mime: 'audio/mpeg', engine: 'edge-tts', voice } : null;
  } catch (e) {
    debugLog.push('edge:err');
    return null;
  }
}

// Tier 5: Free Unlimited MP3 Fallback (100% reliable)
async function tryFreeMp3(cleanText, lang) {
  const tl = lang === 'th' ? 'th' : (lang === 'zh' ? 'zh-CN' : (lang === 'ja' ? 'ja' : 'en'));
  const chunks = splitChunks(cleanText, 170);
  const buffers = [];
  for (const chunk of chunks) {
    const urls = [
      `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`,
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`
    ];
    for (const u of urls) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3200);
      try {
        const r = await fetch(u, {
          signal: ctrl.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Referer': 'https://translate.google.com/'
          }
        });
        clearTimeout(t);
        if (r.ok) {
          const b = Buffer.from(await r.arrayBuffer());
          if (b.length > 128) { buffers.push(b); break; }
        }
      } catch (e) {
        clearTimeout(t);
      }
    }
  }
  return buffers.length ? { buf: Buffer.concat(buffers), mime: 'audio/mpeg', engine: 'free-mp3', voice: tl } : null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'X-TTS-Engine, X-TTS-Voice, X-TTS-Debug');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const debugLog = [];
  try {
    const body = req.method === 'GET'
      ? (req.query || {})
      : (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}));

    const cleanText = stripEmojis(String(body.text || '').slice(0, 600));
    if (!cleanText) return res.status(400).json({ error: 'Missing text parameter' });

    const hasThaiChars = /[\u0E00-\u0E7F]/.test(cleanText);
    const lang = String(body.lang || (hasThaiChars ? 'th' : 'en')).toLowerCase();
    const charKey = String(body.charKey || 'orb').toLowerCase();
    const mood = String(body.mood || 'warm').toLowerCase();
    const rage = Math.max(0, Math.min(100, Number(body.rage || 0)));
    const isMale = (charKey === 'm1' || charKey === 'm2' || charKey === 'orb' || charKey === 'male');

    let edgeVoice = String(body.voice || '').trim();
    if (!edgeVoice) {
      edgeVoice = lang === 'th'
        ? (isMale ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural')
        : lang === 'zh'
        ? (isMale ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural')
        : lang === 'ja'
        ? (isMale ? 'ja-JP-KeitaNeural' : 'ja-JP-NanamiNeural')
        : (isMale ? 'en-US-GuyNeural' : 'en-US-AriaNeural');
    }

    let rateStr = rage >= 80 ? '+14%' : (rage >= 55 ? '+10%' : '+8%');
    if (typeof body.rate === 'string' && /^[+-]\d+%$/.test(body.rate.trim())) {
      rateStr = body.rate.trim();
    } else if (typeof body.rate === 'number' && Number.isFinite(body.rate) && body.rate < 0.9) {
      rateStr = `${Math.round((body.rate - 1.0) * 100)}%`;
    }

    const memKey = `${lang}|${isMale ? 'm' : 'f'}|${mood}|${Math.floor(rage/25)}|${rateStr}|${cleanText}`;
    let out = ttsCacheGet(memKey);
    if (out) {
      debugLog.push('mem:hit');
    } else {
      out =
        (await tryElevenLabs(cleanText, lang, isMale, mood, rage, debugLog)) ||
        (await tryAzureSpeech(cleanText, lang, rateStr, isMale, debugLog)) ||
        (await tryGeminiTts(cleanText, lang, isMale, mood, rage, debugLog)) ||
        (await tryEdgeTts(cleanText, edgeVoice, rateStr, debugLog)) ||
        (await tryFreeMp3(cleanText, lang));
      if (out && out.buf && out.buf.length > 128) ttsCacheSet(memKey, out);
    }

    if (!out || !out.buf || out.buf.length < 128) {
      res.setHeader('X-TTS-Debug', debugLog.join(' | ').slice(0, 300));
      return res.status(502).json({ error: 'All TTS engines failed', debug: debugLog });
    }

    res.setHeader('Content-Type', out.mime || 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-TTS-Engine', out.engine);
    res.setHeader('X-TTS-Voice', out.voice);
    res.setHeader('X-TTS-Debug', debugLog.join(' | ').replace(/[^\x20-\x7E]/g, '').slice(0, 300));
    return res.status(200).send(out.buf);
  } catch (err) {
    return res.status(500).json({ error: 'TTS_SERVER_ERROR', message: String(err && err.message ? err.message : err) });
  }
};
