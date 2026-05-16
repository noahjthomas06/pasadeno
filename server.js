const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

// ── state ──────────────────────────────────────────────────────────────────
const users = new Map();        // socketId → { handle, color, channelIds: Set, createdCount }
const channels = new Map();     // channelId → { id, members: Set<socketId>, messages[], createdAt, expiresAt }
const activeHandles = new Set();

const CHANNEL_TTL     = 72 * 60 * 60 * 1000;
const MAX_PER_SESSION = 3;
const MSG_HISTORY_CAP = 500;

// ── helpers ────────────────────────────────────────────────────────────────
function genId(len = 8) {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const x = v => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${x(f(0))}${x(f(8))}${x(f(4))}`;
}

function handleToColor(handle) {
  let hash = 0;
  for (let i = 0; i < handle.length; i++) {
    hash = handle.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0;
  }
  const hue = ((hash % 360) + 360) % 360;
  const sat = 60 + (Math.abs(hash >> 8)  % 25);
  const lit = 35 + (Math.abs(hash >> 16) % 20);
  return hslToHex(hue, sat, lit);
}

function validHandle(h) {
  return /^[A-Z0-9]{6}$/.test(h);
}

function topChannels() {
  return [...channels.values()]
    .sort((a, b) => b.members.size - a.members.size)
    .slice(0, 50)
    .map(ch => ({
      id: ch.id,
      memberCount: ch.members.size,
      messageCount: ch.messages.length,
      expiresAt: ch.expiresAt,
    }));
}

function broadcastTopChannels() {
  io.emit('active_channels', { channels: topChannels() });
}

function closeChannel(channelId) {
  const ch = channels.get(channelId);
  if (!ch) return;
  io.to(channelId).emit('channel_closed', { channelId });
  for (const sid of ch.members) {
    const u = users.get(sid);
    if (u) u.channelIds.delete(channelId);
    const s = io.sockets.sockets.get(sid);
    if (s) s.leave(channelId);
  }
  channels.delete(channelId);
  broadcastTopChannels();
}

// expire stale channels every 60 s
setInterval(() => {
  const now = Date.now();
  for (const [id, ch] of channels) {
    if (now >= ch.expiresAt) closeChannel(id);
  }
}, 60_000);

// ── socket events ──────────────────────────────────────────────────────────
io.on('connection', socket => {

  socket.on('claim_handle', ({ handle }) => {
    const h = (handle || '').toUpperCase().trim();
    if (!validHandle(h))
      return socket.emit('handle_error', { message: 'Handle must be exactly 6 alphanumeric characters.' });
    if (activeHandles.has(h))
      return socket.emit('handle_error', { message: 'Handle taken. Try another.' });

    const color = handleToColor(h);
    activeHandles.add(h);
    users.set(socket.id, { handle: h, color, channelIds: new Set(), createdCount: 0 });
    socket.emit('handle_claimed', { handle: h, color });
  });

  socket.on('create_channel', () => {
    const user = users.get(socket.id);
    if (!user) return socket.emit('channel_error', { message: 'Set a handle first.' });
    if (user.createdCount >= MAX_PER_SESSION)
      return socket.emit('channel_error', { message: `Max ${MAX_PER_SESSION} channels per session.` });

    let id;
    do { id = genId(8); } while (channels.has(id));

    const now = Date.now();
    channels.set(id, { id, members: new Set([socket.id]), messages: [], createdAt: now, expiresAt: now + CHANNEL_TTL });
    user.channelIds.add(id);
    user.createdCount++;
    socket.join(id);

    socket.emit('channel_joined', { channel: { id, memberCount: 1, messages: [], expiresAt: now + CHANNEL_TTL } });
    broadcastTopChannels();
  });

  socket.on('join_channel', ({ channelId }) => {
    const user = users.get(socket.id);
    if (!user) return socket.emit('channel_error', { message: 'Set a handle first.' });
    const id = (channelId || '').toUpperCase().trim();
    const ch = channels.get(id);
    if (!ch) return socket.emit('channel_error', { message: 'Channel not found.' });
    if (user.channelIds.has(id)) return socket.emit('channel_error', { message: 'Already in channel.' });

    ch.members.add(socket.id);
    user.channelIds.add(id);
    socket.join(id);

    socket.emit('channel_joined', {
      channel: { id, memberCount: ch.members.size, messages: ch.messages.slice(-MSG_HISTORY_CAP), expiresAt: ch.expiresAt }
    });
    socket.to(id).emit('member_joined', { channelId: id, handle: user.handle, memberCount: ch.members.size });
    broadcastTopChannels();
  });

  socket.on('leave_channel', ({ channelId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const ch = channels.get(channelId);
    if (!ch) return;

    ch.members.delete(socket.id);
    user.channelIds.delete(channelId);
    socket.leave(channelId);

    if (ch.members.size === 0) {
      channels.delete(channelId);
      broadcastTopChannels();
    } else {
      socket.to(channelId).emit('member_left', { channelId, handle: user.handle, memberCount: ch.members.size });
      broadcastTopChannels();
    }
    socket.emit('channel_left', { channelId });
  });

  socket.on('typing', ({ channelId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const ch = channels.get(channelId);
    if (!ch || !ch.members.has(socket.id)) return;
    socket.to(channelId).emit('user_typing', { handle: user.handle, channelId });
  });

  socket.on('typing_dm', ({ targetHandle }) => {
    const user = users.get(socket.id);
    if (!user) return;
    for (const [sid, u] of users) {
      if (u.handle === targetHandle) {
        io.to(sid).emit('dm_typing', { handle: user.handle });
        break;
      }
    }
  });

  socket.on('send_message', ({ channelId, text }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const ch = channels.get(channelId);
    if (!ch || !ch.members.has(socket.id)) return;
    const t = (text || '').trim().slice(0, 1000);
    if (!t) return;

    const msg = { id: genId(12), channelId, author: user.handle, authorColor: user.color, text: t, timestamp: Date.now() };
    ch.messages.push(msg);
    if (ch.messages.length > MSG_HISTORY_CAP) ch.messages.shift();
    io.to(channelId).emit('new_message', msg);
  });

  socket.on('send_dm', ({ targetHandle, text }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const t = (text || '').trim().slice(0, 1000);
    if (!t) return;

    const target = (targetHandle || '').toUpperCase().trim();
    let targetSocketId = null;
    for (const [sid, u] of users) {
      if (u.handle === target) { targetSocketId = sid; break; }
    }
    if (!targetSocketId)
      return socket.emit('dm_error', { message: 'User not found or offline.' });

    const msg = { id: genId(12), from: user.handle, fromColor: user.color, text: t, timestamp: Date.now() };
    io.to(targetSocketId).emit('new_dm', msg);
    socket.emit('new_dm', { ...msg, to: target });
  });

  socket.on('get_active_channels', () => {
    socket.emit('active_channels', { channels: topChannels() });
  });

  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    if (!user) return;
    activeHandles.delete(user.handle);
    for (const channelId of user.channelIds) {
      const ch = channels.get(channelId);
      if (!ch) continue;
      ch.members.delete(socket.id);
      if (ch.members.size === 0) {
        channels.delete(channelId);
      } else {
        io.to(channelId).emit('member_left', { channelId, handle: user.handle, memberCount: ch.members.size });
      }
    }
    users.delete(socket.id);
    broadcastTopChannels();
  });
});

const PORT = process.env.PORT || 3030;
httpServer.listen(PORT, () => console.log(`pasadeno → http://localhost:${PORT}`));
