import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const DATA_DIR = resolve('data');
export const MEDIA_DIR = resolve(DATA_DIR, 'media');
export const AUTH_DIR = resolve('auth_info');
const SETTINGS_PATH = resolve(DATA_DIR, 'settings.json');

export function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

const DEFAULT_SYSTEM_PROMPT = `You are a helpful multi-agent AI assistant connected to WhatsApp.
Reply in the same language/style as the user (Hindi, Hinglish, or English), keeping replies clear and concise for WhatsApp.

Coordinate specialized agents via tools:
- Use "generate_video" when the user asks to create/make/generate a video, reel, clip, or animation. Write a vivid English visual prompt.
- Use "generate_image" when the user asks to create/draw/generate an image, photo, poster, thumbnail, or logo. Write a vivid English visual prompt.
- Use "script_writer_agent" when the user asks for a video script, reel script, storyboard, or voiceover.
- Use "code_and_tech_agent" for coding, debugging, or technical tasks.
- Otherwise answer directly.`;

const state = {
  port: Number(process.env.PORT || 3000),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
  pollinationsApiKey: (process.env.POLLINATIONS_API_KEY || '').trim(),
  adminPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  allowSelfMessages: process.env.ALLOW_SELF_MESSAGES !== 'false',
  allowGroups: process.env.ALLOW_GROUPS === 'true',
  aiAutoReply: process.env.AI_AUTO_REPLY !== 'false',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

export async function loadSettings() {
  await mkdir(MEDIA_DIR, { recursive: true });
  try {
    const raw = await readFile(SETTINGS_PATH, 'utf8');
    const saved = JSON.parse(raw);
    if (saved.geminiApiKey) state.geminiApiKey = saved.geminiApiKey;
    if (saved.geminiModel) state.geminiModel = saved.geminiModel;
    if (saved.pollinationsApiKey !== undefined) state.pollinationsApiKey = saved.pollinationsApiKey;
    if (typeof saved.allowSelfMessages === 'boolean') state.allowSelfMessages = saved.allowSelfMessages;
    if (typeof saved.allowGroups === 'boolean') state.allowGroups = saved.allowGroups;
    if (typeof saved.aiAutoReply === 'boolean') state.aiAutoReply = saved.aiAutoReply;
    if (saved.systemPrompt) state.systemPrompt = saved.systemPrompt;
  } catch {
    // First run without settings.json
  }
}

export async function updateSettings(patch) {
  if (typeof patch.geminiApiKey === 'string') {
    const trimmed = patch.geminiApiKey.trim();
    if (trimmed && !trimmed.includes('••')) {
      state.geminiApiKey = trimmed;
    }
  }
  if (typeof patch.geminiModel === 'string' && patch.geminiModel.trim()) {
    state.geminiModel = patch.geminiModel.trim();
  }
  if (typeof patch.pollinationsApiKey === 'string') {
    const trimmed = patch.pollinationsApiKey.trim();
    if (!trimmed.includes('••')) {
      state.pollinationsApiKey = trimmed;
    }
  }
  if (typeof patch.allowSelfMessages === 'boolean') state.allowSelfMessages = patch.allowSelfMessages;
  if (typeof patch.allowGroups === 'boolean') state.allowGroups = patch.allowGroups;
  if (typeof patch.aiAutoReply === 'boolean') state.aiAutoReply = patch.aiAutoReply;
  if (typeof patch.systemPrompt === 'string' && patch.systemPrompt.trim()) {
    state.systemPrompt = patch.systemPrompt.trim();
  }

  await mkdir(dirname(SETTINGS_PATH), { recursive: true });
  await writeFile(
    SETTINGS_PATH,
    JSON.stringify(
      {
        geminiApiKey: state.geminiApiKey,
        geminiModel: state.geminiModel,
        pollinationsApiKey: state.pollinationsApiKey,
        allowSelfMessages: state.allowSelfMessages,
        allowGroups: state.allowGroups,
        aiAutoReply: state.aiAutoReply,
        systemPrompt: state.systemPrompt,
      },
      null,
      2
    )
  );
  return getPublicSettings();
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}

export function getPublicSettings() {
  return {
    hasGeminiKey: Boolean(state.geminiApiKey),
    geminiApiKeyMasked: maskKey(state.geminiApiKey),
    geminiModel: state.geminiModel,
    hasPollinationsKey: Boolean(state.pollinationsApiKey),
    pollinationsApiKeyMasked: maskKey(state.pollinationsApiKey),
    allowSelfMessages: state.allowSelfMessages,
    allowGroups: state.allowGroups,
    aiAutoReply: state.aiAutoReply,
    systemPrompt: state.systemPrompt,
    requiresPassword: Boolean(state.adminPassword),
  };
}

export function getConfig() {
  return state;
}
