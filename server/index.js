import express from 'express';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { clearAgentHistory } from './agent.js';
import {
  getConfig,
  getPublicSettings,
  loadSettings,
  MEDIA_DIR,
  updateSettings,
} from './config.js';
import { isFfmpegAvailable } from './media.js';
import {
  getMessages,
  listChats,
  loadStore,
  markChatRead,
  subscribeEvents,
  toggleChatAi,
} from './store.js';
import {
  getConnectionState,
  initWhatsAppOnBoot,
  logoutWhatsApp,
  refreshContactDp,
  requestPairing,
  sendManualMessage,
  triggerAiFromWeb,
} from './whatsapp.js';

await loadSettings();
await loadStore();

const cfg = getConfig();
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

app.use(express.json({ limit: '2mb' }));

// Health endpoint for Render
app.get('/api/health', async (_req, res) => {
  res.json({
    ok: true,
    whatsapp: getConnectionState().status,
    ffmpeg: await isFfmpegAvailable(),
  });
});

// Optional password guard for API endpoints when ADMIN_PASSWORD is set
function requireAuth(req, res, next) {
  if (!cfg.adminPassword) return next();
  const provided = req.headers['x-admin-password'] || req.query.password || '';
  if (provided === cfg.adminPassword) return next();
  return res.status(401).json({ error: 'Dashboard password required or invalid.' });
}

app.get('/api/auth-check', (req, res) => {
  if (!cfg.adminPassword) return res.json({ ok: true, requiresPassword: false });
  const provided = req.headers['x-admin-password'] || '';
  return res.json({ ok: provided === cfg.adminPassword, requiresPassword: true });
});

app.get('/api/status', requireAuth, async (_req, res) => {
  res.json({
    ...getConnectionState(),
    ffmpegAvailable: await isFfmpegAvailable(),
    settings: getPublicSettings(),
  });
});

app.post('/api/pair', requireAuth, async (req, res) => {
  try {
    const result = await requestPairing(req.body?.phone);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Pairing failed' });
  }
});

app.post('/api/logout', requireAuth, async (_req, res) => {
  try {
    await logoutWhatsApp();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Logout failed' });
  }
});

app.get('/api/chats', requireAuth, (_req, res) => {
  res.json({ chats: listChats() });
});

app.get('/api/chats/:jid/messages', requireAuth, (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  markChatRead(jid);
  refreshContactDp(jid).catch(() => {});
  res.json({ messages: getMessages(jid) });
});

app.post('/api/chats/:jid/send', requireAuth, async (req, res) => {
  try {
    const jid = decodeURIComponent(req.params.jid);
    const message = await sendManualMessage(jid, req.body?.text);
    res.json({ ok: true, message });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Send failed' });
  }
});

app.post('/api/chats/:jid/ask-ai', requireAuth, async (req, res) => {
  try {
    const jid = decodeURIComponent(req.params.jid);
    await triggerAiFromWeb(jid, req.body?.prompt);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'AI execution failed' });
  }
});

app.post('/api/chats/:jid/ai-toggle', requireAuth, (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  const chat = toggleChatAi(jid, req.body?.enabled);
  res.json({ ok: true, chat });
});

app.post('/api/chats/:jid/reset-memory', requireAuth, (req, res) => {
  const jid = decodeURIComponent(req.params.jid);
  clearAgentHistory(jid);
  res.json({ ok: true });
});

app.get('/api/settings', requireAuth, (_req, res) => {
  res.json(getPublicSettings());
});

app.post('/api/settings', requireAuth, async (req, res) => {
  try {
    const updated = await updateSettings(req.body || {});
    res.json({ ok: true, settings: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Failed to save settings' });
  }
});

// Serve generated media and static WhatsApp Web UI
app.use('/media', express.static(MEDIA_DIR));
app.use(express.static(resolve('public')));

// WebSocket real-time feed
wss.on('connection', (ws, req) => {
  if (cfg.adminPassword) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.searchParams.get('password') !== cfg.adminPassword) {
      ws.close(4001, 'Unauthorized');
      return;
    }
  }
  ws.send(JSON.stringify({ type: 'status', payload: getConnectionState() }));
});

subscribeEvents((evt) => {
  const data = JSON.stringify(evt);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(data);
    }
  }
});

server.listen(cfg.port, () => {
  console.log(`🌐 WhatsApp AI Web Studio running on http://localhost:${cfg.port}`);
  initWhatsAppOnBoot().catch((err) => console.error('Boot WA error:', err));
});
