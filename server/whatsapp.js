import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import pino from 'pino';
import { handleIncomingMessage } from './agent.js';
import { AUTH_DIR, getConfig, normalizePhone } from './config.js';
import { saveMediaFile } from './media.js';
import {
  addMessage,
  emitEvent,
  formatJidLabel,
  getChat,
  upsertChat,
} from './store.js';

const DP_CACHE_TTL_MS = 60 * 60 * 1000;
const sentMessageIds = new Set();

let activeSock = null;
let connectionStatus = 'disconnected'; // 'disconnected' | 'connecting' | 'pairing' | 'connected'
let connectedUser = null;
let lastPairingCode = null;
let reconnectTimer = null;
let isShuttingDown = false;

function trackSentMessage(res) {
  const id = res?.key?.id;
  if (!id) return;
  sentMessageIds.add(id);
  if (sentMessageIds.size > 1000) {
    const oldest = sentMessageIds.values().next().value;
    sentMessageIds.delete(oldest);
  }
}

function getJidUser(jid) {
  return String(jid || '').split('@')[0].split(':')[0];
}

function extractMessageText(message) {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    ''
  );
}

function setStatus(status, extra = {}) {
  connectionStatus = status;
  emitEvent('status', getConnectionState(extra));
}

export function getConnectionState(extra = {}) {
  return {
    status: connectionStatus,
    user: connectedUser,
    pairingCode: lastPairingCode,
    ...extra,
  };
}

export async function refreshContactDp(jid, force = false) {
  if (!activeSock || connectionStatus !== 'connected') return null;
  const chat = getChat(jid);
  if (!force && chat && Date.now() - (chat.dpCheckedAt || 0) < DP_CACHE_TTL_MS) {
    return chat.dpUrl || null;
  }

  let dpUrl = null;
  try {
    dpUrl = await activeSock.profilePictureUrl(jid, 'image');
  } catch {
    dpUrl = null;
  }

  upsertChat(jid, {
    dpUrl,
    dpCheckedAt: Date.now(),
  });
  return dpUrl;
}

async function closeActiveSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeSock) {
    try {
      activeSock.ev.removeAllListeners();
      await activeSock.end(undefined);
    } catch {
      // Ignore socket teardown errors
    }
    activeSock = null;
  }
}

async function sendWaReply(sock, jid, reply, quoted) {
  if (!reply) return;

  if (reply.kind === 'text') {
    const sent = await sock.sendMessage(jid, { text: reply.text }, quoted ? { quoted } : undefined);
    trackSentMessage(sent);
    addMessage(jid, {
      id: sent?.key?.id,
      senderRole: 'ai',
      senderName: '🤖 AI Agent',
      type: 'text',
      text: reply.text,
    });
    return;
  }

  if (reply.kind === 'media') {
    const { media, caption } = reply;
    if (media.type === 'video') {
      if (media.tooLargeForWhatsApp) {
        const text = `${caption}\n\n_(Video 16MB limit se badi hai — web dashboard par dekh sakte hain)_`;
        const sent = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
        trackSentMessage(sent);
        addMessage(jid, {
          id: sent?.key?.id,
          senderRole: 'ai',
          senderName: '🤖 AI Video Agent',
          type: 'video',
          text: media.prompt,
          mediaUrl: media.mediaUrl,
        });
      } else {
        const sent = await sock.sendMessage(
          jid,
          { video: media.buffer, mimetype: 'video/mp4', caption },
          quoted ? { quoted } : undefined
        );
        trackSentMessage(sent);
        addMessage(jid, {
          id: sent?.key?.id,
          senderRole: 'ai',
          senderName: '🤖 AI Video Agent',
          type: 'video',
          text: media.prompt,
          mediaUrl: media.mediaUrl,
        });
      }
      return;
    }

    if (media.type === 'image') {
      const sent = await sock.sendMessage(
        jid,
        { image: media.buffer, caption },
        quoted ? { quoted } : undefined
      );
      trackSentMessage(sent);
      addMessage(jid, {
        id: sent?.key?.id,
        senderRole: 'ai',
        senderName: '🤖 AI Image Agent',
        type: 'image',
        text: media.prompt,
        mediaUrl: media.mediaUrl,
      });
    }
  }
}

async function startSocket({ pairingPhone = null, onPairingCode = null } = {}) {
  await closeActiveSocket();

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  setStatus(pairingPhone ? 'pairing' : 'connecting');

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
    auth: state,
    markOnlineOnConnect: false,
  });

  activeSock = sock;
  let pairingRequested = false;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('contacts.upsert', (contacts) => {
    for (const c of contacts) {
      if (!c.id) continue;
      const name = c.notify || c.name || c.verifiedName;
      if (name) {
        upsertChat(c.id, { name });
      }
    }
  });

  sock.ev.on('connection.update', async (update) => {
    if (sock !== activeSock) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr && pairingPhone && !sock.authState.creds.registered && !pairingRequested) {
      pairingRequested = true;
      try {
        const rawCode = await sock.requestPairingCode(pairingPhone);
        const formatted = rawCode?.match(/.{1,4}/g)?.join('-') || rawCode;
        lastPairingCode = formatted;
        setStatus('pairing', { pairingCode: formatted });
        emitEvent('pairing_code', { code: formatted, phone: pairingPhone });
        onPairingCode?.(null, formatted);
      } catch (err) {
        pairingRequested = false;
        const msg = err?.message || 'Pairing code generation failed';
        emitEvent('error', { message: msg });
        onPairingCode?.(new Error(msg));
      }
    }

    if (connection === 'open') {
      lastPairingCode = null;
      const myPhone = getJidUser(sock.user?.id);
      connectedUser = {
        id: sock.user?.id,
        lid: sock.user?.lid || null,
        phone: myPhone,
        name: sock.user?.name || `+${myPhone}`,
      };
      setStatus('connected');
      console.log(`✅ WhatsApp connected as +${myPhone}`);
    } else if (connection === 'close') {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (isLoggedOut) {
        connectedUser = null;
        lastPairingCode = null;
        setStatus('disconnected');
        await rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});
        console.log('🔒 WhatsApp logged out. Auth cleared.');
      } else if (!isShuttingDown && sock.authState.creds.registered) {
        setStatus('connecting');
        reconnectTimer = setTimeout(() => {
          startSocket().catch((err) => console.error('Reconnect error:', err));
        }, 3000);
      } else if (!sock.authState.creds.registered && pairingPhone && !pairingRequested) {
        onPairingCode?.(new Error(`Connection closed before pairing (code ${statusCode || 'unknown'})`));
        setStatus('disconnected');
      } else {
        setStatus('disconnected');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (sock !== activeSock || type !== 'notify') return;

    const cfg = getConfig();
    const myPhone = getJidUser(sock.user?.id);
    const myLid = getJidUser(sock.user?.lid);

    for (const m of messages) {
      try {
        if (!m.message) continue;
        const jid = m.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;

        // Skip messages sent programmatically by our bot (already recorded)
        if (sentMessageIds.has(m.key.id)) continue;

        const isGroup = jid.endsWith('@g.us');
        if (isGroup && !cfg.allowGroups) continue;

        const senderUser = getJidUser(jid);
        const isSelfChat = Boolean(
          (myPhone && senderUser === myPhone) || (myLid && senderUser === myLid)
        );

        let text = extractMessageText(m.message).trim();
        let incomingMediaUrl = null;
        let msgType = 'text';

        if (m.message.imageMessage) {
          msgType = 'image';
          try {
            const buffer = await downloadMediaMessage(m, 'buffer', {});
            const saved = await saveMediaFile(buffer, 'jpg');
            incomingMediaUrl = saved.mediaUrl;
          } catch {
            // Keep caption if media download fails
          }
          if (!text) text = '[Photo]';
        } else if (m.message.videoMessage) {
          msgType = 'video';
          if (!text) text = '[Video]';
        }

        if (!text && !incomingMediaUrl) continue;

        const displayName = isSelfChat
          ? 'You (Message Yourself)'
          : m.pushName || formatJidLabel(jid);

        upsertChat(jid, {
          name: displayName,
          isSelf: isSelfChat,
        });
        refreshContactDp(jid).catch(() => {});

        // Manual message sent by the user from their phone to someone else
        if (m.key.fromMe && !isSelfChat) {
          addMessage(jid, {
            id: m.key.id,
            senderRole: 'manual',
            senderName: '🧑 You (Phone)',
            type: msgType,
            text,
            mediaUrl: incomingMediaUrl,
            timestamp: Number(m.messageTimestamp || Date.now() / 1000) * 1000,
          });
          continue;
        }

        // Message from a contact OR self-chat ("Message Yourself")
        if (m.key.fromMe && isSelfChat && !cfg.allowSelfMessages) {
          addMessage(jid, {
            id: m.key.id,
            senderRole: 'manual',
            senderName: '🧑 You',
            type: msgType,
            text,
            mediaUrl: incomingMediaUrl,
            timestamp: Number(m.messageTimestamp || Date.now() / 1000) * 1000,
          });
          continue;
        }

        addMessage(jid, {
          id: m.key.id,
          senderRole: 'contact',
          senderName: displayName,
          pushName: displayName,
          type: msgType,
          text,
          mediaUrl: incomingMediaUrl,
          timestamp: Number(m.messageTimestamp || Date.now() / 1000) * 1000,
        });

        const chatState = getChat(jid);
        const shouldAiReply = cfg.aiAutoReply && (chatState?.aiEnabled ?? true);
        if (!shouldAiReply || !text || text === '[Photo]' || text === '[Video]') {
          continue;
        }

        await sock.sendPresenceUpdate('composing', jid);
        emitEvent('ai_status', { jid, status: '🤖 AI soch raha hai...' });

        const reply = await handleIncomingMessage(jid, text, async (statusMsg) => {
          emitEvent('ai_status', { jid, status: statusMsg });
        });

        await sendWaReply(sock, jid, reply, m);
      } catch (err) {
        console.error('❌ Error handling WhatsApp message:', err);
        const jid = m?.key?.remoteJid;
        if (jid) {
          emitEvent('ai_status', { jid, status: null });
          const errText = `⚠️ AI Error: ${err?.message || 'Kuch problem aa gayi.'}`;
          try {
            const sent = await sock.sendMessage(jid, { text: errText }, { quoted: m });
            trackSentMessage(sent);
            addMessage(jid, {
              id: sent?.key?.id,
              senderRole: 'ai',
              senderName: '🤖 AI Agent',
              type: 'text',
              text: errText,
            });
          } catch {
            // Ignore send failure
          }
        }
      } finally {
        if (m?.key?.remoteJid) {
          emitEvent('ai_status', { jid: m.key.remoteJid, status: null });
          await sock.sendPresenceUpdate('paused', m.key.remoteJid).catch(() => {});
        }
      }
    }
  });
}

export async function initWhatsAppOnBoot() {
  const credsPath = resolve(AUTH_DIR, 'creds.json');
  if (existsSync(credsPath)) {
    await startSocket();
  } else {
    setStatus('disconnected');
  }
}

export async function requestPairing(rawPhone) {
  const phone = normalizePhone(rawPhone);
  if (!phone || phone.length < 8) {
    throw new Error('Valid WhatsApp number daalein (country code ke saath, jaise 919876543210).');
  }

  lastPairingCode = null;
  connectedUser = null;
  await closeActiveSocket();
  await rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectPromise(new Error('Pairing code timeout — dobara try karein.'));
      }
    }, 30000);

    startSocket({
      pairingPhone: phone,
      onPairingCode: (err, code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (err) rejectPromise(err);
        else resolvePromise({ code, phone });
      },
    }).catch((err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        rejectPromise(err);
      }
    });
  });
}

export async function logoutWhatsApp() {
  isShuttingDown = true;
  try {
    if (activeSock && connectionStatus === 'connected') {
      await activeSock.logout().catch(() => {});
    }
    await closeActiveSocket();
    await rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});
    connectedUser = null;
    lastPairingCode = null;
    setStatus('disconnected');
  } finally {
    isShuttingDown = false;
  }
}

export async function sendManualMessage(jid, text) {
  if (!activeSock || connectionStatus !== 'connected') {
    throw new Error('WhatsApp connected nahi hai.');
  }
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Message empty hai.');

  const sent = await activeSock.sendMessage(jid, { text: clean });
  trackSentMessage(sent);
  return addMessage(jid, {
    id: sent?.key?.id,
    senderRole: 'manual',
    senderName: '🧑 You (Web)',
    type: 'text',
    text: clean,
  });
}

export async function triggerAiFromWeb(jid, prompt) {
  if (!activeSock || connectionStatus !== 'connected') {
    throw new Error('WhatsApp connected nahi hai.');
  }
  const clean = String(prompt || '').trim();
  if (!clean) throw new Error('Prompt empty hai.');

  emitEvent('ai_status', { jid, status: '🤖 AI Web prompt run kar raha hai...' });
  try {
    const reply = await handleIncomingMessage(jid, clean, async (statusMsg) => {
      emitEvent('ai_status', { jid, status: statusMsg });
    });
    await sendWaReply(activeSock, jid, reply, null);
    return reply;
  } finally {
    emitEvent('ai_status', { jid, status: null });
  }
}
