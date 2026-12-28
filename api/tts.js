// Vercel Serverless Function: /api/tts
// Converts text to natural human speech (audio/mpeg) using Microsoft Edge TTS (msedge-tts)
// Default voice: en-US-AriaNeural, rate: "+8%" (with automatic Thai & Male voice support + resilient fallback)

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

function stripEmojis(str) {
  return String(str || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitChunks(text, maxLen = 170) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > 0 && chunks.length < 6) {
    if (rest.length <= maxLen) {
      chunks.push(rest);
      break;
    }
    let cut = -1;
    for (const sep of ['! ', '? ', '. ', ', ', ' ', '!', '?', '.', ',']) {
      const idx = rest.lastIndexOf(sep, maxLen);
      if (idx > 40) {
        cut = idx + sep.length;
        break;
      }
    }
    if (cut === -1) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return chunks.filter(Boolean);
}

async function fallbackFreeMp3(text, lang) {
  const tl = lang === 'th' ? 'th' : (lang === 'zh' ? 'zh-CN' : (lang === 'ja' ? 'ja' : 'en'));
  const chunks = splitChunks(text, 170);
  const buffers = [];
  for (const chunk of chunks) {
    const urls = [
      `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`,
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`
    ];
    let got = null;
    for (const u of urls) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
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
          if (b.length > 128) {
            got = b;
            break;
          }
        }
      } catch (e) {
        clearTimeout(t);
      }
    }
    if (got) buffers.push(got);
  }
  return buffers.length ? Buffer.concat(buffers) : null;
}

async function synthesizeEdgeTts(text, voice, rateStr) {
  const tts = new MsEdgeTTS();
  await Promise.race([
    tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Edge metadata timeout')), 2200))
  ]);

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(buf);
    };
    const timer = setTimeout(() => done(new Error('Edge TTS timeout')), 2800);

    try {
      const result = tts.toStream(text, { rate: rateStr });
      const audioStream = (result && result.audioStream) ? result.audioStream : result;
      const chunks = [];

      const finalize = () => {
        const buf = Buffer.concat(chunks);
        if (buf.length < 128) return done(new Error('Empty Edge TTS stream'));
        done(null, buf);
      };
      audioStream.on('data', (chunk) => {
        if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        else if (chunk) chunks.push(Buffer.from(chunk));
      });
      audioStream.on('end', finalize);
      audioStream.on('close', finalize);
      audioStream.on('error', (err) => done(err || new Error('Edge TTS stream error')));
    } catch (err) {
      done(err);
    }
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = req.method === 'GET'
      ? (req.query || {})
      : (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}));

    const cleanText = stripEmojis(String(body.text || '').slice(0, 600));
    if (!cleanText) {
      return res.status(400).json({ error: 'Missing text parameter' });
    }

    const hasThaiChars = /[\u0E00-\u0E7F]/.test(cleanText);
    const lang = String(body.lang || (hasThaiChars ? 'th' : 'en')).toLowerCase();
    const charKey = String(body.charKey || 'f1').toLowerCase();
    const isMale = (charKey === 'm1' || charKey === 'm2' || charKey === 'male');

    // Default requested voice: en-US-AriaNeural (with Thai & Male neural voices when appropriate)
    let voice = String(body.voice || '').trim();
    if (!voice) {
      if (lang === 'th') {
        voice = isMale ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural';
      } else if (lang === 'zh') {
        voice = isMale ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural';
      } else if (lang === 'ja') {
        voice = isMale ? 'ja-JP-KeitaNeural' : 'ja-JP-NanamiNeural';
      } else {
        voice = isMale ? 'en-US-GuyNeural' : 'en-US-AriaNeural';
      }
    }

    // Default requested speed: rate: "+8%" (supports numeric override like 0.75 -> "-25%")
    let rateStr = '+8%';
    if (typeof body.rate === 'string' && /^[+-]\d+%$/.test(body.rate.trim())) {
      rateStr = body.rate.trim();
    } else if (typeof body.rate === 'number' && Number.isFinite(body.rate)) {
      if (body.rate < 0.9) {
        rateStr = `${Math.round((body.rate - 1.0) * 100)}%`;
      } else if (body.rate > 1.02) {
        rateStr = `+${Math.min(30, Math.round((body.rate - 1.0) * 100) + 8)}%`;
      } else {
        rateStr = '+8%';
      }
    }

    let audioBuf = null;
    let engineUsed = 'edge-tts';

    try {
      audioBuf = await synthesizeEdgeTts(cleanText, voice, rateStr);
    } catch (edgeErr) {
      // Resilient fallback if Microsoft Edge TTS blocks datacenter IP or times out
      engineUsed = 'free-mp3';
      audioBuf = await fallbackFreeMp3(cleanText, lang);
    }

    if (!audioBuf || audioBuf.length < 128) {
      return res.status(502).json({ error: 'TTS synthesis failed' });
    }

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-TTS-Engine', engineUsed);
    res.setHeader('X-TTS-Voice', voice);
    return res.status(200).send(audioBuf);
  } catch (err) {
    return res.status(500).json({ error: 'TTS_SERVER_ERROR', message: String(err && err.message ? err.message : err) });
  }
};
