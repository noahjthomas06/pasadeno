// ── grain texture ────────────────────────────────────────────────────────────
(function () {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255 | 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = (Math.random() * 12) | 0;
  }
  ctx.putImageData(img, 0, 0);
  const grain = document.getElementById('grain');
  grain.style.backgroundImage = `url(${cv.toDataURL()})`;
})();

// ── invite param ─────────────────────────────────────────────────────────────
const pendingJoin = new URLSearchParams(window.location.search).get('join');
if (pendingJoin) history.replaceState({}, '', window.location.pathname);

// ── state ────────────────────────────────────────────────────────────────────
let myHandle = null;
let myColor  = null;
let view     = 'browse';         // welcome | channel | dm | browse
let activeCh = null;             // current channel id
let activeDm = null;             // current dm handle

const channels = {};             // id → { messages[], memberCount, expiresAt, unread }
const dms      = {};             // handle → { messages[], color, unread }

// ── socket ───────────────────────────────────────────────────────────────────
const socket = io();

// ── DOM refs ─────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const entryScreen  = $('entry-screen');
const appScreen    = $('app-screen');
const handleInput  = $('handle-input');
const enterBtn     = $('enter-btn');
const handleError  = $('handle-error');
const mySwatch     = $('my-swatch');
const myHandleEl   = $('my-handle');
const sidebar      = $('sidebar');
const sidebarToggle= $('sidebar-toggle');
const chList       = $('ch-list');
const dmListEl     = $('dm-list');
const newChBtn     = $('new-ch-btn');
const browseBtn    = $('browse-btn');
const joinInput    = $('join-input');
const joinBtn      = $('join-btn');
const chError      = $('ch-error');
const dmTargetInput= $('dm-target-input');
const dmOpenBtn    = $('dm-open-btn');
const dmError      = $('dm-error');

// views
const vWelcome  = $('v-welcome');
const vChannel  = $('v-channel');
const vDm       = $('v-dm');
const vBrowse   = $('v-browse');

const vChId      = $('v-ch-id');
const vChMembers = $('v-ch-members');
const vChExpires = $('v-ch-expires');
const chMsgs     = $('ch-msgs');
const chTyping   = $('ch-typing');
const chInput    = $('ch-input');
const chSend     = $('ch-send');
const inviteBtn  = $('invite-btn');
const leaveBtn   = $('leave-btn');

const vDmSwatch  = $('v-dm-swatch');
const vDmHandle  = $('v-dm-handle');
const dmMsgs     = $('dm-msgs');
const dmTyping   = $('dm-typing');
const dmInput    = $('dm-input');
const dmSend     = $('dm-send');
const closeDmBtn = $('close-dm-btn');

const browseList    = $('browse-list');
const refreshBtn    = $('refresh-btn');

// ── utilities ─────────────────────────────────────────────────────────────────
function sanitize(val) {
  return val.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtExpiry(ts) {
  const d = ts - Date.now();
  if (d <= 0) return 'EXPIRED';
  const h = Math.floor(d / 3_600_000);
  const m = Math.floor((d % 3_600_000) / 60_000);
  return h > 0 ? `${h}H ${m}M` : `${m}M`;
}

function clearErr(el, ms = 3500) {
  setTimeout(() => { el.textContent = ''; }, ms);
}

let toastTimer = null;
function toast(msg) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
}

// ── view switching ────────────────────────────────────────────────────────────
function showView(name) {
  vWelcome.classList.add('hidden');
  vChannel.classList.add('hidden');
  vDm.classList.add('hidden');
  vBrowse.classList.add('hidden');
  view = name;
  if (name === 'welcome') vWelcome.classList.remove('hidden');
  if (name === 'channel') vChannel.classList.remove('hidden');
  if (name === 'dm')      vDm.classList.remove('hidden');
  if (name === 'browse')  vBrowse.classList.remove('hidden');
  sidebar.classList.remove('open');
}

function goHome() {
  browseList.innerHTML = '<div class="browse-empty">LOADING_</div>';
  showView('browse');
  socket.emit('get_active_channels');
}

// ── sidebar rendering ─────────────────────────────────────────────────────────
function renderChannelList() {
  chList.innerHTML = '';
  for (const id of Object.keys(channels)) {
    const li = document.createElement('li');
    const ch = channels[id];
    if (id === activeCh && view === 'channel') li.classList.add('active');
    if (ch.unread) {
      const pip = document.createElement('span');
      pip.className = 'unread-pip';
      li.appendChild(pip);
    }
    const t = document.createElement('span');
    t.textContent = id;
    li.appendChild(t);
    li.addEventListener('click', () => openChannel(id));
    chList.appendChild(li);
  }
}

function renderDmList() {
  dmListEl.innerHTML = '';
  for (const [handle, data] of Object.entries(dms)) {
    const li = document.createElement('li');
    if (handle === activeDm && view === 'dm') li.classList.add('active');
    if (data.unread) {
      const pip = document.createElement('span');
      pip.className = 'unread-pip';
      li.appendChild(pip);
    }
    const sw = document.createElement('div');
    sw.className = 'swatch';
    sw.style.background = data.color;
    li.appendChild(sw);
    const t = document.createElement('span');
    t.textContent = handle;
    li.appendChild(t);
    li.addEventListener('click', () => openDm(handle));
    dmListEl.appendChild(li);
  }
}

// ── open views ────────────────────────────────────────────────────────────────
function openChannel(id) {
  activeCh = id;
  const ch = channels[id];
  if (!ch) return;
  ch.unread = false;
  vChId.textContent = id;
  vChMembers.textContent = `${ch.memberCount || 0} ONLINE`;
  vChExpires.textContent  = `EXPIRES ${fmtExpiry(ch.expiresAt)}`;
  renderMsgs(chMsgs, ch.messages);
  showView('channel');
  renderChannelList();
  chInput.focus();
}

function openDm(handle) {
  activeDm = handle;
  const d = dms[handle] || (dms[handle] = { messages: [], color: '#888', unread: false });
  d.unread = false;
  vDmSwatch.style.background = d.color;
  vDmHandle.textContent = handle;
  renderMsgs(dmMsgs, d.messages);
  showView('dm');
  renderDmList();
  dmInput.focus();
}

// ── message rendering ─────────────────────────────────────────────────────────
function renderMsgs(container, messages) {
  container.innerHTML = '';
  messages.forEach(m => appendMsg(container, m));
  container.scrollTop = container.scrollHeight;
}

function appendMsg(container, m) {
  if (m.system) {
    const div = document.createElement('div');
    div.className = 'sys-msg';
    div.textContent = '— ' + m.text;
    container.appendChild(div);
  } else {
    const div = document.createElement('div');
    div.className = 'msg';

    const author = document.createElement('div');
    author.className = 'msg-author';

    const sw = document.createElement('div');
    sw.className = 'swatch';
    sw.style.background = m.authorColor || m.fromColor || '#888';
    author.appendChild(sw);

    const name = document.createElement('span');
    const msgAuthor = m.author || m.from;
    name.textContent = msgAuthor;
    if (msgAuthor !== myHandle) {
      name.classList.add('handle-link');
      name.addEventListener('click', () => {
        const color = m.authorColor || m.fromColor;
        if (!dms[msgAuthor]) dms[msgAuthor] = { messages: [], color: color || '#888', unread: false };
        else if (color) dms[msgAuthor].color = color;
        openDm(msgAuthor);
      });
    }
    author.appendChild(name);

    const text = document.createElement('div');
    text.className = 'msg-text';
    text.textContent = m.text;

    const time = document.createElement('div');
    time.className = 'msg-time';
    time.textContent = fmtTime(m.timestamp);

    div.appendChild(author);
    div.appendChild(text);
    div.appendChild(time);
    container.appendChild(div);
  }

  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
  if (nearBottom) container.scrollTop = container.scrollHeight;
}

// ── entry ─────────────────────────────────────────────────────────────────────
handleInput.addEventListener('input', e => {
  e.target.value = sanitize(e.target.value).slice(0, 6);
});
handleInput.addEventListener('keydown', e => { if (e.key === 'Enter') enterBtn.click(); });

enterBtn.addEventListener('click', () => {
  const h = handleInput.value.trim().toUpperCase();
  handleError.textContent = '';
  if (h.length !== 6) {
    handleError.textContent = 'Handle must be exactly 6 characters.';
    return;
  }
  socket.emit('claim_handle', { handle: h });
});

socket.on('handle_claimed', ({ handle, color }) => {
  myHandle = handle;
  myColor  = color;
  myHandleEl.textContent = handle;
  mySwatch.style.background = color;
  entryScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
  if (pendingJoin) {
    socket.emit('join_channel', { channelId: pendingJoin.toUpperCase() });
  } else {
    goHome();
  }
});

socket.on('handle_error', ({ message }) => {
  handleError.textContent = message;
});

// ── channel controls ──────────────────────────────────────────────────────────
newChBtn.addEventListener('click', () => socket.emit('create_channel'));

socket.on('channel_joined', ({ channel }) => {
  channels[channel.id] = {
    messages: channel.messages || [],
    memberCount: channel.memberCount,
    expiresAt: channel.expiresAt,
    unread: false,
  };
  renderChannelList();
  openChannel(channel.id);
  chError.textContent = '';
});

socket.on('channel_error', ({ message }) => {
  chError.textContent = message;
  clearErr(chError);
});

joinInput.addEventListener('input', e => {
  e.target.value = sanitize(e.target.value).slice(0, 8);
});
joinInput.addEventListener('keydown', e => { if (e.key === 'Enter') joinBtn.click(); });

joinBtn.addEventListener('click', () => {
  const id = joinInput.value.trim().toUpperCase();
  chError.textContent = '';
  if (id.length !== 8) {
    chError.textContent = 'ID must be 8 characters.';
    clearErr(chError);
    return;
  }
  socket.emit('join_channel', { channelId: id });
  joinInput.value = '';
});

inviteBtn.addEventListener('click', () => {
  if (!activeCh) return;
  const url = `${window.location.origin}${window.location.pathname}?join=${activeCh}`;
  navigator.clipboard.writeText(url).then(() => toast('INVITE LINK COPIED'));
});

leaveBtn.addEventListener('click', () => {
  if (activeCh) socket.emit('leave_channel', { channelId: activeCh });
});

socket.on('channel_left', ({ channelId }) => {
  delete channels[channelId];
  if (activeCh === channelId) { activeCh = null; chTyping.classList.remove('active'); goHome(); }
  renderChannelList();
});

socket.on('channel_closed', ({ channelId }) => {
  const wasCurrent = activeCh === channelId;
  delete channels[channelId];
  if (wasCurrent) { activeCh = null; goHome(); toast('CHANNEL CLOSED'); }
  renderChannelList();
});

// click channel ID to copy
vChId.addEventListener('click', () => {
  if (!activeCh) return;
  navigator.clipboard.writeText(activeCh).then(() => toast('COPIED'));
});

socket.on('new_message', msg => {
  const ch = channels[msg.channelId];
  if (!ch) return;
  ch.messages.push(msg);
  if (view === 'channel' && activeCh === msg.channelId) {
    appendMsg(chMsgs, msg);
  } else {
    ch.unread = true;
    renderChannelList();
  }
});

socket.on('member_joined', ({ channelId, handle, memberCount }) => {
  const ch = channels[channelId];
  if (!ch) return;
  ch.memberCount = memberCount;
  const sys = { system: true, text: `${handle} joined`, timestamp: Date.now() };
  ch.messages.push(sys);
  if (view === 'channel' && activeCh === channelId) {
    appendMsg(chMsgs, sys);
    vChMembers.textContent = `${memberCount} ONLINE`;
  }
});

socket.on('member_left', ({ channelId, handle, memberCount }) => {
  const ch = channels[channelId];
  if (!ch) return;
  ch.memberCount = memberCount;
  const sys = { system: true, text: `${handle} left`, timestamp: Date.now() };
  ch.messages.push(sys);
  if (view === 'channel' && activeCh === channelId) {
    appendMsg(chMsgs, sys);
    vChMembers.textContent = `${memberCount} ONLINE`;
  }
});

chSend.addEventListener('click', sendChannelMsg);
chInput.addEventListener('keydown', e => { if (e.key === 'Enter') sendChannelMsg(); });

let chTypingThrottle = false;
chInput.addEventListener('input', () => {
  if (!activeCh || chTypingThrottle) return;
  socket.emit('typing', { channelId: activeCh });
  chTypingThrottle = true;
  setTimeout(() => { chTypingThrottle = false; }, 2000);
});

function sendChannelMsg() {
  const text = chInput.value.trim();
  if (!text || !activeCh) return;
  socket.emit('send_message', { channelId: activeCh, text });
  chInput.value = '';
}

// ── dm controls ───────────────────────────────────────────────────────────────
dmTargetInput.addEventListener('input', e => {
  e.target.value = sanitize(e.target.value).slice(0, 6);
});
dmTargetInput.addEventListener('keydown', e => { if (e.key === 'Enter') dmOpenBtn.click(); });

dmOpenBtn.addEventListener('click', () => {
  const target = dmTargetInput.value.trim().toUpperCase();
  dmError.textContent = '';
  if (!target || target.length !== 6) {
    dmError.textContent = 'Handle must be 6 characters.';
    clearErr(dmError);
    return;
  }
  if (target === myHandle) {
    dmError.textContent = 'Cannot DM yourself.';
    clearErr(dmError);
    return;
  }
  if (!dms[target]) dms[target] = { messages: [], color: '#888', unread: false };
  openDm(target);
  dmTargetInput.value = '';
});

socket.on('new_dm', msg => {
  const partner = msg.from === myHandle ? msg.to : msg.from;
  if (!dms[partner]) dms[partner] = { messages: [], color: msg.fromColor || '#888', unread: false };
  if (msg.from !== myHandle) dms[partner].color = msg.fromColor;
  dms[partner].messages.push(msg);

  if (view === 'dm' && activeDm === partner) {
    appendMsg(dmMsgs, msg);
    dms[partner].unread = false;
  } else if (msg.from !== myHandle) {
    dms[partner].unread = true;
  }
  renderDmList();
});

socket.on('dm_error', ({ message }) => {
  dmError.textContent = message;
  clearErr(dmError);
});

closeDmBtn.addEventListener('click', () => { activeDm = null; goHome(); renderDmList(); });

dmSend.addEventListener('click', sendDmMsg);
dmInput.addEventListener('keydown', e => { if (e.key === 'Enter') sendDmMsg(); });

let dmTypingThrottle = false;
dmInput.addEventListener('input', () => {
  if (!activeDm || dmTypingThrottle) return;
  socket.emit('typing_dm', { targetHandle: activeDm });
  dmTypingThrottle = true;
  setTimeout(() => { dmTypingThrottle = false; }, 2000);
});

function sendDmMsg() {
  const text = dmInput.value.trim();
  if (!text || !activeDm) return;
  socket.emit('send_dm', { targetHandle: activeDm, text });
  dmInput.value = '';
}

// ── typing indicators ─────────────────────────────────────────────────────────
const typingTimers = {};

function showTyping(bar, key) {
  bar.classList.add('active');
  clearTimeout(typingTimers[key]);
  typingTimers[key] = setTimeout(() => bar.classList.remove('active'), 3000);
}

socket.on('user_typing', ({ channelId }) => {
  if (view === 'channel' && activeCh === channelId) showTyping(chTyping, channelId);
});

socket.on('dm_typing', () => {
  if (view === 'dm') showTyping(dmTyping, 'dm');
});

// ── browse ────────────────────────────────────────────────────────────────────
browseBtn.addEventListener('click', goHome);
refreshBtn.addEventListener('click', () => socket.emit('get_active_channels'));

socket.on('active_channels', ({ channels: list }) => {
  if (view === 'browse') renderBrowse(list);
});

function renderBrowse(list) {
  browseList.innerHTML = '';
  if (!list.length) {
    const wrap = document.createElement('div');
    wrap.className = 'browse-empty';

    const label = document.createElement('div');
    label.className = 'browse-empty-label';
    label.textContent = 'NO ACTIVE CHANNELS';

    const btn = document.createElement('button');
    btn.className = 'browse-create-btn';
    btn.textContent = '+ CREATE CHANNEL';
    btn.addEventListener('click', () => socket.emit('create_channel'));

    wrap.appendChild(label);
    wrap.appendChild(btn);
    browseList.appendChild(wrap);
    return;
  }
  list.forEach(ch => {
    const row = document.createElement('div');
    row.className = 'browse-row';

    const id = document.createElement('div');
    id.className = 'browse-id';
    id.textContent = ch.id;

    const meta = document.createElement('div');
    meta.className = 'browse-meta';
    meta.textContent = `${ch.memberCount} ONLINE · ${ch.messageCount} MSGS · ${fmtExpiry(ch.expiresAt)}`;

    const btn = document.createElement('button');
    btn.className = 'browse-join';
    btn.textContent = channels[ch.id] ? 'OPEN' : 'JOIN';
    btn.addEventListener('click', () => {
      if (channels[ch.id]) {
        openChannel(ch.id);
      } else {
        socket.emit('join_channel', { channelId: ch.id });
      }
    });

    row.appendChild(id);
    row.appendChild(meta);
    row.appendChild(btn);
    browseList.appendChild(row);
  });
}

// ── mobile sidebar ────────────────────────────────────────────────────────────
sidebarToggle.addEventListener('click', () => sidebar.classList.toggle('open'));
document.addEventListener('click', e => {
  if (window.innerWidth <= 640
      && sidebar.classList.contains('open')
      && !sidebar.contains(e.target)
      && e.target !== sidebarToggle) {
    sidebar.classList.remove('open');
  }
});

// ── connection lifecycle ──────────────────────────────────────────────────────
socket.on('connect', () => {
  if (myHandle) socket.emit('claim_handle', { handle: myHandle });
});

// ── on load ───────────────────────────────────────────────────────────────────
handleInput.focus();
