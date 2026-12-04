import { GoogleGenAI, Type } from '@google/genai';
import { getConfig } from './config.js';
import { generateImage, generateVideo } from './media.js';

const MAX_HISTORY_MESSAGES = 12;
const chatHistories = new Map();

let cachedKey = '';
let cachedClient = null;

function getGeminiClient() {
  const cfg = getConfig();
  if (!cfg.geminiApiKey) {
    throw new Error('GEMINI_API_KEY set nahi hai. Website ke Settings button mein jaakar apni key save karein.');
  }
  if (!cachedClient || cachedKey !== cfg.geminiApiKey) {
    cachedClient = new GoogleGenAI({ apiKey: cfg.geminiApiKey });
    cachedKey = cfg.geminiApiKey;
  }
  return cachedClient;
}

const AGENT_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'generate_video',
        description: 'Generate a free animated AI MP4 video from a descriptive visual prompt.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            prompt: {
              type: Type.STRING,
              description: 'Detailed English visual prompt describing scene, subject, lighting, and camera mood.',
            },
            aspect_ratio: {
              type: Type.STRING,
              description: 'Video aspect ratio: "16:9" (landscape), "9:16" (reels/shorts), or "1:1" (square).',
            },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'generate_image',
        description: 'Generate a free AI image, photo, poster, logo, or thumbnail from a visual prompt.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            prompt: {
              type: Type.STRING,
              description: 'Detailed English visual prompt describing the image.',
            },
            aspect_ratio: {
              type: Type.STRING,
              description: 'Aspect ratio: "1:1", "16:9", or "9:16".',
            },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'script_writer_agent',
        description: 'Write a video script, hook, scene breakdown, and voiceover.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING, description: 'Topic or idea of the video.' },
            duration_seconds: { type: Type.NUMBER, description: 'Target video duration in seconds.' },
            style: { type: Type.STRING, description: 'Tone/style (e.g., cinematic, funny, educational, reel).' },
          },
          required: ['topic'],
        },
      },
      {
        name: 'code_and_tech_agent',
        description: 'Specialized engineering agent for writing code, debugging, or technical help.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            task: { type: Type.STRING, description: 'Coding or technical task description.' },
          },
          required: ['task'],
        },
      },
    ],
  },
];

function getHistory(chatId) {
  if (!chatHistories.has(chatId)) {
    chatHistories.set(chatId, []);
  }
  return chatHistories.get(chatId);
}

function appendHistory(chatId, role, text) {
  const history = getHistory(chatId);
  history.push({ role, parts: [{ text }] });
  if (history.length > MAX_HISTORY_MESSAGES) {
    history.splice(0, history.length - MAX_HISTORY_MESSAGES);
  }
}

export function clearAgentHistory(chatId) {
  chatHistories.delete(chatId);
}

const HELP_TEXT = `*WhatsApp AI Multi-Agent Ready*

Bas normal message bhejein, jaise:
- "Ek lion ka image bana ke do"
- "Ek futuristic car ka cinematic video bana do"
- "30 sec ka tech reel script likho"
- "Python mein automation script likho"

*Commands:*
- \`/video <prompt>\` — Seedha video generate karein
- \`/image <prompt>\` — Seedha image generate karein
- \`/reset\` — Chat memory clear karein
- \`/help\` — Ye menu dekhein`;

async function runToolCall(call, onStatus) {
  const cfg = getConfig();
  const args = call.args || {};

  if (call.name === 'generate_video') {
    await onStatus?.('🎬 Video agent kaam kar raha hai...');
    const media = await generateVideo(args.prompt, args.aspect_ratio || '16:9', onStatus);
    return { kind: 'media', media, caption: `🎬 *Generated Video*\n_${args.prompt}_` };
  }

  if (call.name === 'generate_image') {
    await onStatus?.('🎨 Image agent image bana raha hai...');
    const media = await generateImage(args.prompt, args.aspect_ratio || '1:1', onStatus);
    return { kind: 'media', media, caption: `🎨 *Generated Image*\n_${args.prompt}_` };
  }

  if (call.name === 'script_writer_agent') {
    const ai = getGeminiClient();
    const res = await ai.models.generateContent({
      model: cfg.geminiModel,
      contents: `Write a crisp WhatsApp-formatted video script for: "${args.topic}". Duration: ${args.duration_seconds || 30}s. Style: ${args.style || 'engaging'}. Include Hook, Scenes, and Voiceover.`,
    });
    return { kind: 'text', text: res.text || 'Script ready nahi ho payi.' };
  }

  if (call.name === 'code_and_tech_agent') {
    const ai = getGeminiClient();
    const res = await ai.models.generateContent({
      model: cfg.geminiModel,
      contents: `You are a senior software engineer. Solve this concisely for WhatsApp:\n${args.task}`,
    });
    return { kind: 'text', text: res.text || 'Code response generate nahi ho paya.' };
  }

  return null;
}

/**
 * Route an incoming message through Gemini multi-agent tools or direct commands.
 */
export async function handleIncomingMessage(chatId, rawText, onStatus) {
  const cfg = getConfig();
  const text = String(rawText || '').trim();
  if (!text) return null;

  const lower = text.toLowerCase();
  if (lower === '/help' || lower === 'help') {
    return { kind: 'text', text: HELP_TEXT };
  }
  if (lower === '/reset') {
    clearAgentHistory(chatId);
    return { kind: 'text', text: '🧹 Is chat ki AI memory reset ho gayi hai.' };
  }
  if (lower.startsWith('/video ')) {
    const prompt = text.slice(7).trim();
    if (!prompt) return { kind: 'text', text: 'Use: `/video <description>`' };
    await onStatus?.('🎬 Video generate ho raha hai...');
    const media = await generateVideo(prompt, '16:9', onStatus);
    return { kind: 'media', media, caption: `🎬 *Generated Video*\n_${prompt}_` };
  }
  if (lower.startsWith('/image ')) {
    const prompt = text.slice(7).trim();
    if (!prompt) return { kind: 'text', text: 'Use: `/image <description>`' };
    await onStatus?.('🎨 Image generate ho rahi hai...');
    const media = await generateImage(prompt, '1:1', onStatus);
    return { kind: 'media', media, caption: `🎨 *Generated Image*\n_${prompt}_` };
  }

  const ai = getGeminiClient();
  const history = getHistory(chatId);
  const contents = [...history, { role: 'user', parts: [{ text }] }];

  const response = await ai.models.generateContent({
    model: cfg.geminiModel,
    contents,
    config: {
      systemInstruction: cfg.systemPrompt,
      tools: AGENT_TOOLS,
    },
  });

  const toolCalls = response.functionCalls;
  if (toolCalls && toolCalls.length > 0) {
    const toolResult = await runToolCall(toolCalls[0], onStatus);
    if (toolResult) {
      appendHistory(chatId, 'user', text);
      appendHistory(
        chatId,
        'model',
        toolResult.kind === 'media'
          ? `[Generated ${toolResult.media.type}: ${toolResult.media.prompt}]`
          : toolResult.text
      );
      return toolResult;
    }
  }

  const replyText = response.text?.trim() || 'Samajh nahi aaya, thoda clear likhein.';
  appendHistory(chatId, 'user', text);
  appendHistory(chatId, 'model', replyText);
  return { kind: 'text', text: replyText };
}
