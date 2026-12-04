import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { getConfig, MEDIA_DIR } from './config.js';

const execFileAsync = promisify(execFile);
const MAX_WHATSAPP_VIDEO_BYTES = 16 * 1024 * 1024;

function getDimensions(aspectRatio) {
  switch (aspectRatio) {
    case '16:9':
      return { width: 1024, height: 576 };
    case '9:16':
      return { width: 576, height: 1024 };
    default:
      return { width: 768, height: 768 };
  }
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function isFfmpegAvailable() {
  try {
    await execFileAsync('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save a media buffer to data/media/ so the Web UI can render it inline.
 */
export async function saveMediaFile(buffer, ext) {
  await mkdir(MEDIA_DIR, { recursive: true });
  const fileName = `${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const fullPath = resolve(MEDIA_DIR, fileName);
  await writeFile(fullPath, buffer);
  return {
    fileName,
    fullPath,
    mediaUrl: `/media/${fileName}`,
  };
}

/**
 * Generate a 100% free AI image via Pollinations.AI and save it locally for Web UI + WhatsApp.
 */
export async function generateImage(prompt, aspectRatio = '1:1', onStatus) {
  const cfg = getConfig();
  const { width, height } = getDimensions(aspectRatio);
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const encoded = encodeURIComponent(prompt);

  const url = cfg.pollinationsApiKey
    ? `https://gen.pollinations.ai/image/${encoded}?model=flux&width=${width}&height=${height}&nologo=true&seed=${seed}`
    : `https://image.pollinations.ai/prompt/${encoded}?width=${width}&height=${height}&nologo=true&seed=${seed}`;

  const headers = cfg.pollinationsApiKey
    ? { Authorization: `Bearer ${cfg.pollinationsApiKey}` }
    : {};

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { headers });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && contentType.startsWith('image/')) {
      const buffer = Buffer.from(await res.arrayBuffer());
      const saved = await saveMediaFile(buffer, 'jpg');
      return {
        type: 'image',
        buffer,
        mediaUrl: saved.mediaUrl,
        remoteUrl: url,
        prompt,
      };
    }

    const bodyText = await res.text();
    if (res.status === 402 && attempt === 0) {
      const match = bodyText.match(/Retry after\s+(\d+)s/i);
      const waitSeconds = match ? Math.min(Number(match[1]) + 2, 50) : 20;
      await onStatus?.(`⏳ Free image queue limit — ${waitSeconds}s wait karke auto-retry kar raha hoon...`);
      await sleep(waitSeconds * 1000);
      continue;
    }

    throw new Error(`Free image generation failed (${res.status}): ${bodyText.slice(0, 180)}`);
  }

  throw new Error('Free image generation failed after retry.');
}

/**
 * Generate a 100% free 6-second animated Ken Burns MP4 video using AI image + ffmpeg.
 */
export async function generateVideo(prompt, aspectRatio = '16:9', onStatus) {
  const ffmpegOk = await isFfmpegAvailable();
  if (!ffmpegOk) {
    throw new Error(
      'Video rendering ke liye `ffmpeg` zaroori hai. Render par Docker automatically `ffmpeg` install kar deta hai; local Termux par `pkg install ffmpeg` chahiye.'
    );
  }

  await onStatus?.('🖼️ AI scene frame generate kar raha hoon...');
  const frame = await generateImage(prompt, aspectRatio, onStatus);
  const { width, height } = getDimensions(aspectRatio);

  await onStatus?.('🎬 Frame ko smooth animated MP4 video mein render kar raha hoon...');
  const workDir = await mkdtemp(join(tmpdir(), 'wa-web-vid-'));
  const imgPath = join(workDir, 'frame.jpg');
  const outPath = join(workDir, 'output.mp4');

  try {
    await writeFile(imgPath, frame.buffer);
    await execFileAsync('ffmpeg', [
      '-y',
      '-loop',
      '1',
      '-i',
      imgPath,
      '-vf',
      `scale=${width * 2}:${height * 2},zoompan=z='min(zoom+0.0012,1.25)':d=150:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=25`,
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath,
    ]);

    const buffer = await readFile(outPath);
    const saved = await saveMediaFile(buffer, 'mp4');
    return {
      type: 'video',
      buffer,
      mediaUrl: saved.mediaUrl,
      tooLargeForWhatsApp: buffer.length > MAX_WHATSAPP_VIDEO_BYTES,
      prompt,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
