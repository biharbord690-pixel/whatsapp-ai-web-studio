import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DATA_DIR } from './config.js';

const STORE_PATH = resolve(DATA_DIR, 'store.json');
const MAX_MESSAGES_PER_CHAT = 150;

const chats = new Map();
const messagesByChat = new Map();
const listeners = new Set();

let saveTimer = null;

export function subscribeEvents(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitEvent(type, payload) {
  const evt = { type, payload, timestamp: Date.now() };
  for (const fn of listeners) {
    try {
      fn(evt);
    } catch {
      // Ignore closed WS listeners
    }
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await mkdir(DATA_DIR, { recursive: true });
      const data = {
        chats: Array.from(chats.values()),
        messages: Object.fromEntries(messagesByChat.entries()),
      };
      await writeFile(STORE_PATH, JSON.stringify(data));
    } catch (err) {
      console.error('Failed to persist store:', err.message);
    }
  }, 500);
}

export async function loadStore() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await readFile(STORE_PATH, 'utf8');
    const data = JSON.parse(raw);
    for (const c of data.chats || []) {
      chats.set(c.jid, c);
    }
    for (const [jid, msgs] of Object.entries(data.messages || {})) {
      messagesByChat.set(jid, msgs);
    }
  } catch {
    // Fresh store
  }
}

export function formatJidLabel(jid) {
  const user = String(jid || '').split('@')[0].split(':')[0];
  if (jid?.endsWith('@g.us')) return `Group (${user})`;
  if (/^\d{8,15}$/.test(user)) return `+${user}`;
  return user || jid;
}

export function upsertChat(jid, patch = {}) {
  const existing = chats.get(jid) || {
    jid,
    name: formatJidLabel(jid),
    phone: String(jid || '').split('@')[0].split(':')[0],
    isGroup: String(jid || '').endsWith('@g.us'),
    isSelf: false,
    dpUrl: null,
    dpCheckedAt: 0,
    lastMessage: '',
    lastTimestamp: 0,
    lastSenderRole: 'contact',
    unreadCount: 0,
    aiEnabled: true,
  };

  const updated = {
    ...existing,
    ...patch,
    name: patch.name || existing.name || formatJidLabel(jid),
  };

  chats.set(jid, updated);
  scheduleSave();
  emitEvent('chat_update', updated);
  return updated;
}

export function getChat(jid) {
  return chats.get(jid) || null;
}

export function listChats() {
  return Array.from(chats.values()).sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
}

export function addMessage(jid, msg) {
  const list = messagesByChat.get(jid) || [];
  if (msg.id && list.some((m) => m.id === msg.id)) {
    return null;
  }

  const entry = {
    id: msg.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    jid,
    senderRole: msg.senderRole || 'contact', // 'contact' | 'ai' | 'manual'
    senderName: msg.senderName || formatJidLabel(jid),
    type: msg.type || 'text', // 'text' | 'image' | 'video'
    text: msg.text || '',
    mediaUrl: msg.mediaUrl || null,
    timestamp: msg.timestamp || Date.now(),
  };

  list.push(entry);
  if (list.length > MAX_MESSAGES_PER_CHAT) {
    list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
  }
  messagesByChat.set(jid, list);

  const preview =
    entry.type === 'video'
      ? `🎬 ${entry.text || 'Generated Video'}`
      : entry.type === 'image'
        ? `🎨 ${entry.text || 'Generated Image'}`
        : entry.text;

  const existing = chats.get(jid);
  upsertChat(jid, {
    name: entry.senderRole === 'contact' && msg.pushName ? msg.pushName : existing?.name,
    lastMessage: preview.slice(0, 120),
    lastTimestamp: entry.timestamp,
    lastSenderRole: entry.senderRole,
    unreadCount: entry.senderRole === 'contact' ? (existing?.unreadCount || 0) + 1 : 0,
  });

  scheduleSave();
  emitEvent('message_new', { jid, message: entry });
  return entry;
}

export function getMessages(jid) {
  return messagesByChat.get(jid) || [];
}

export function markChatRead(jid) {
  const existing = chats.get(jid);
  if (existing && existing.unreadCount > 0) {
    upsertChat(jid, { unreadCount: 0 });
  }
}

export function toggleChatAi(jid, enabled) {
  return upsertChat(jid, { aiEnabled: Boolean(enabled) });
}
