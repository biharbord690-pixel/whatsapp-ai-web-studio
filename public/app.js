const state = {
  chats: [],
  activeJid: null,
  messages: [],
  filter: 'all',
  search: '',
  composerMode: 'manual',
  password: localStorage.getItem('wa_ai_admin_pw') || '',
};

const el = (id) => document.getElementById(id);

function headers(extra = {}) {
  const h = { ...extra };
  if (state.password) h['x-admin-password'] = state.password;
  return h;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: headers({
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    el('authOverlay').classList.remove('hidden');
    throw new Error(data.error || 'Unauthorized');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderAvatar(targetEl, chat) {
  if (chat?.dpUrl) {
    targetEl.innerHTML = `<img src="${escapeHtml(chat.dpUrl)}" alt="DP" loading="lazy" />`;
  } else {
    const label = String(chat?.name || '?').replace(/^\+/, '').slice(0, 2).toUpperCase();
    targetEl.textContent = label || '?';
  }
}

function updateConnectionBadge(conn) {
  const badge = el('connectionBadge');
  badge.className = `status-pill ${conn.status || 'disconnected'}`;

  if (conn.status === 'connected') {
    badge.textContent = `Connected: +${conn.user?.phone || ''}`;
    el('logoutBtn').classList.remove('hidden');
    el('pairModal').classList.add('hidden');
  } else if (conn.status === 'pairing') {
    badge.textContent = 'Waiting for 8-digit code...';
    el('logoutBtn').classList.add('hidden');
  } else if (conn.status === 'connecting') {
    badge.textContent = 'Connecting...';
    el('logoutBtn').classList.add('hidden');
  } else {
    badge.textContent = 'Disconnected';
    el('logoutBtn').classList.add('hidden');
  }
}

function renderChats() {
  const container = el('chatList');
  const q = state.search.toLowerCase();

  const filtered = state.chats.filter((c) => {
    if (state.filter === 'ai' && c.lastSenderRole !== 'ai') return false;
    if (state.filter === 'unread' && !c.unreadCount) return false;
    if (q) {
      const hay = `${c.name} ${c.phone} ${c.lastMessage}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-sidebar"><p>No matching chats.</p></div>`;
    return;
  }

  container.innerHTML = '';
  for (const chat of filtered) {
    const item = document.createElement('div');
    item.className = `chat-item ${chat.jid === state.activeJid ? 'active' : ''}`;
    item.onclick = () => selectChat(chat.jid);

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    renderAvatar(avatar, chat);

    const rolePrefix = chat.lastSenderRole === 'ai' ? '🤖 ' : chat.lastSenderRole === 'manual' ? '🧑 ' : '';
    const body = document.createElement('div');
    body.className = 'chat-item-body';
    body.innerHTML = `
      <div class="chat-item-top">
        <span class="chat-item-name">${escapeHtml(chat.name)}</span>
        <span class="chat-item-time">${formatTime(chat.lastTimestamp)}</span>
      </div>
      <div class="chat-item-bottom">
        <span class="chat-item-preview">${rolePrefix}${escapeHtml(chat.lastMessage || 'No messages')}</span>
        ${chat.unreadCount ? `<span class="unread-badge">${chat.unreadCount}</span>` : ''}
      </div>
    `;

    item.append(avatar, body);
    container.appendChild(item);
  }
}

function renderMessages() {
  const container = el('messagesContainer');
  container.innerHTML = '';

  for (const msg of state.messages) {
    const isOutgoing = msg.senderRole === 'ai' || msg.senderRole === 'manual';
    const row = document.createElement('div');
    row.className = `msg-row ${isOutgoing ? 'outgoing' : 'incoming'} ${msg.senderRole === 'ai' ? 'ai' : ''}`;

    let mediaHtml = '';
    if (msg.type === 'image' && msg.mediaUrl) {
      mediaHtml = `<a href="${escapeHtml(msg.mediaUrl)}" target="_blank"><img class="msg-media" src="${escapeHtml(msg.mediaUrl)}" alt="Image" /></a>`;
    } else if (msg.type === 'video' && msg.mediaUrl) {
      mediaHtml = `<video class="msg-media" src="${escapeHtml(msg.mediaUrl)}" controls playsinline></video>`;
    }

    row.innerHTML = `
      <div class="msg-bubble">
        <div class="msg-sender">${escapeHtml(msg.senderName)}</div>
        <div class="msg-text">${escapeHtml(msg.text)}</div>
        ${mediaHtml}
        <div class="msg-time">${formatTime(msg.timestamp)}</div>
      </div>
    `;
    container.appendChild(row);
  }

  container.scrollTop = container.scrollHeight;
}

async function selectChat(jid) {
  state.activeJid = jid;
  el('appShell').classList.add('chat-open');
  el('welcomeView').classList.add('hidden');
  el('activeChatView').classList.remove('hidden');

  const chat = state.chats.find((c) => c.jid === jid);
  if (chat) {
    chat.unreadCount = 0;
    renderAvatar(el('activeAvatar'), chat);
    el('activeName').textContent = chat.name;
    el('activeSubtitle').textContent = chat.isSelf ? 'Message Yourself' : `+${chat.phone}`;
    el('chatAiToggle').checked = chat.aiEnabled !== false;
  }

  renderChats();
  const data = await api(`/api/chats/${encodeURIComponent(jid)}/messages`);
  state.messages = data.messages || [];
  renderMessages();
}

function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const pwQuery = state.password ? `?password=${encodeURIComponent(state.password)}` : '';
  const ws = new WebSocket(`${proto}//${location.host}/ws${pwQuery}`);

  ws.onmessage = (event) => {
    const { type, payload } = JSON.parse(event.data);
    if (type === 'status') {
      updateConnectionBadge(payload);
    } else if (type === 'pairing_code') {
      el('pairingCodeDisplay').textContent = payload.code;
      el('pairingResult').classList.remove('hidden');
    } else if (type === 'chat_update') {
      const idx = state.chats.findIndex((c) => c.jid === payload.jid);
      if (idx >= 0) state.chats[idx] = payload;
      else state.chats.unshift(payload);
      state.chats.sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
      renderChats();

      if (payload.jid === state.activeJid) {
        renderAvatar(el('activeAvatar'), payload);
        el('activeName').textContent = payload.name;
        el('chatAiToggle').checked = payload.aiEnabled !== false;
      }
    } else if (type === 'message_new') {
      if (payload.jid === state.activeJid) {
        if (!state.messages.some((m) => m.id === payload.message.id)) {
          state.messages.push(payload.message);
          renderMessages();
        }
      }
    } else if (type === 'ai_status') {
      if (payload.jid === state.activeJid) {
        const banner = el('aiStatusBanner');
        if (payload.status) {
          banner.textContent = payload.status;
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }
    }
  };

  ws.onclose = () => {
    setTimeout(connectWebSocket, 3000);
  };
}

async function loadInitialData() {
  const [statusData, chatsData] = await Promise.all([api('/api/status'), api('/api/chats')]);
  updateConnectionBadge(statusData);
  state.chats = chatsData.chats || [];
  renderChats();

  const warnings = [];
  if (!statusData.settings?.hasGeminiKey) {
    warnings.push('⚠️ GEMINI_API_KEY missing — Settings (⚙️) mein add karein.');
  }
  if (!statusData.ffmpegAvailable) {
    warnings.push('ℹ️ Local ffmpeg missing — Render par Docker automatic ffmpeg install karega.');
  }
  const warnBox = el('envWarnings');
  if (warnings.length) {
    warnBox.innerHTML = warnings.join('<br/>');
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }

  if (statusData.pairingCode) {
    el('pairingCodeDisplay').textContent = statusData.pairingCode;
    el('pairingResult').classList.remove('hidden');
  }
  connectWebSocket();
}

async function openSettingsModal() {
  const s = await api('/api/settings');
  el('setGeminiKey').value = s.geminiApiKeyMasked || '';
  el('setGeminiModel').value = s.geminiModel || 'gemini-3.5-flash-lite';
  el('setPollinationsKey').value = s.pollinationsApiKeyMasked || '';
  el('setAiAuto').checked = s.aiAutoReply;
  el('setSelfMsgs').checked = s.allowSelfMessages;
  el('setGroups').checked = s.allowGroups;
  el('setSystemPrompt').value = s.systemPrompt || '';
  el('settingsMsg').classList.add('hidden');
  el('settingsModal').classList.remove('hidden');
}

// Event Wiring
el('openPairBtn').onclick = () => el('pairModal').classList.remove('hidden');
el('welcomePairBtn').onclick = () => el('pairModal').classList.remove('hidden');
el('closePairBtn').onclick = () => el('pairModal').classList.add('hidden');

el('openSettingsBtn').onclick = openSettingsModal;
el('welcomeSettingsBtn').onclick = openSettingsModal;
el('closeSettingsBtn').onclick = () => el('settingsModal').classList.add('hidden');

el('mobileBackBtn').onclick = () => {
  el('appShell').classList.remove('chat-open');
};

el('generateCodeBtn').onclick = async () => {
  const btn = el('generateCodeBtn');
  const err = el('pairError');
  err.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Generating...';
  try {
    const res = await api('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ phone: el('pairPhoneInput').value }),
    });
    el('pairingCodeDisplay').textContent = res.code;
    el('pairingResult').classList.remove('hidden');
  } catch (e) {
    err.textContent = e.message;
    err.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Code';
  }
};

el('copyCodeBtn').onclick = async () => {
  const raw = el('pairingCodeDisplay').textContent.replace('-', '').trim();
  await navigator.clipboard.writeText(raw);
  el('copyCodeBtn').textContent = '✅ Copied!';
  setTimeout(() => (el('copyCodeBtn').textContent = '📋 Copy Code'), 2000);
};

el('logoutBtn').onclick = async () => {
  if (!confirm('WhatsApp unlink / logout karein?')) return;
  await api('/api/logout', { method: 'POST' });
};

el('chatAiToggle').onchange = async (e) => {
  if (!state.activeJid) return;
  await api(`/api/chats/${encodeURIComponent(state.activeJid)}/ai-toggle`, {
    method: 'POST',
    body: JSON.stringify({ enabled: e.target.checked }),
  });
};

el('resetMemoryBtn').onclick = async () => {
  if (!state.activeJid) return;
  await api(`/api/chats/${encodeURIComponent(state.activeJid)}/reset-memory`, { method: 'POST' });
  alert('Chat AI memory cleared.');
};

el('chatSearch').oninput = (e) => {
  state.search = e.target.value;
  renderChats();
};

document.querySelectorAll('.filter-tab').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.filter-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter;
    renderChats();
  };
});

document.querySelectorAll('.mode-chip').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.mode-chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.composerMode = btn.dataset.mode;
    const placeholders = {
      manual: 'Type a manual WhatsApp message...',
      ai: 'Ask AI agent (chat, script, image, or video) & send...',
      image: 'Describe the free AI image to generate & send...',
      video: 'Describe the free AI video to render & send...',
    };
    el('messageInput').placeholder = placeholders[state.composerMode];
  };
});

el('composerForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!state.activeJid) return;
  const text = el('messageInput').value.trim();
  if (!text) return;

  const sendBtn = el('sendBtn');
  sendBtn.disabled = true;
  el('messageInput').value = '';

  try {
    if (state.composerMode === 'manual') {
      await api(`/api/chats/${encodeURIComponent(state.activeJid)}/send`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
    } else {
      const prompt =
        state.composerMode === 'image'
          ? `/image ${text}`
          : state.composerMode === 'video'
            ? `/video ${text}`
            : text;
      await api(`/api/chats/${encodeURIComponent(state.activeJid)}/ask-ai`, {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      });
    }
  } catch (err) {
    alert(err.message);
  } finally {
    sendBtn.disabled = false;
  }
};

el('settingsForm').onsubmit = async (e) => {
  e.preventDefault();
  await api('/api/settings', {
    method: 'POST',
    body: JSON.stringify({
      geminiApiKey: el('setGeminiKey').value,
      geminiModel: el('setGeminiModel').value,
      pollinationsApiKey: el('setPollinationsKey').value,
      aiAutoReply: el('setAiAuto').checked,
      allowSelfMessages: el('setSelfMsgs').checked,
      allowGroups: el('setGroups').checked,
      systemPrompt: el('setSystemPrompt').value,
    }),
  });
  el('settingsMsg').textContent = '✅ Settings saved!';
  el('settingsMsg').classList.remove('hidden');
  loadInitialData().catch(() => {});
};

el('authSubmitBtn').onclick = async () => {
  state.password = el('adminPasswordInput').value;
  localStorage.setItem('wa_ai_admin_pw', state.password);
  const check = await fetch('/api/auth-check', { headers: headers() }).then((r) => r.json());
  if (check.ok) {
    el('authOverlay').classList.add('hidden');
    loadInitialData();
  } else {
    el('authError').textContent = 'Wrong password.';
    el('authError').classList.remove('hidden');
  }
};

(async () => {
  try {
    const check = await fetch('/api/auth-check', { headers: headers() }).then((r) => r.json());
    if (check.requiresPassword && !check.ok) {
      el('authOverlay').classList.remove('hidden');
    } else {
      await loadInitialData();
    }
  } catch (err) {
    console.error('Init error:', err);
  }
})();
