require('dotenv').config();

const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
const server = http.createServer(app);
const webSocketServer = new WebSocketServer({ noServer: true });
const meetings = new Map();
const clientsByMeeting = new Map();
const port = Number(process.env.PORT) || 4174;

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname, { dotfiles: 'deny', index: 'index.html' }));

class ApiError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    providers: { jitsi: true }
  });
});

app.post('/api/meetings', async (req, res, next) => {
  try {
    const {
      title,
      date,
      startTime = '',
      duration = '30',
      description = '',
      participants = '',
      provider = 'jitsi'
    } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new ApiError('Provide a meeting title (up to 120 characters) and a valid meeting date.', 400);
    }
    if (typeof startTime !== 'string' || (startTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) ||
        typeof duration !== 'string' || !['15', '30', '45', '60', '90'].includes(duration) ||
        typeof description !== 'string' || description.length > 500) {
      throw new ApiError('Provide a valid start time, meeting duration, and description (up to 500 characters).', 400);
    }
    if (provider !== 'jitsi') {
      throw new ApiError('Only Jitsi Meet is currently supported.', 400);
    }
    const id = crypto.randomUUID();
    const roomName = `meetflow-${id.replace(/-/g, '')}`;
    const meeting = {
      id,
      roomId: id,
      roomName,
      title: title.trim(),
      date,
      startTime,
      duration,
      description: description.trim(),
      participants: typeof participants === 'string' ? participants.slice(0, 500) : '',
      provider,
      callUrl: `https://meet.jit.si/${roomName}`,
      transcript: '',
      status: 'Scheduled',
      candidates: [],
      createdAt: new Date().toISOString()
    };
    meetings.set(id, meeting);
    res.status(201).json(meeting);
  } catch (error) {
    next(error);
  }
});

app.get('/api/meetings/:id', (req, res) => {
  const meeting = meetings.get(req.params.id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found. Ask the organizer to create a new room link.' });
    return;
  }
  res.json(meeting);
});

app.post('/api/meetings/:id/end', (req, res) => {
  const meeting = meetings.get(req.params.id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  meeting.endedAt = new Date().toISOString();
  meeting.status = 'Processing transcript';
  broadcast(req.params.id, { type: 'meeting:ended', endedAt: meeting.endedAt });
  res.json({ status: meeting.status });
});

app.post('/api/meetings/:id/transcript', (req, res, next) => {
  const meeting = meetings.get(req.params.id);
  if (!meeting) {
    next(new ApiError('Meeting not found.', 404));
    return;
  }
  if (!meeting.transcript.trim()) {
    next(new ApiError('No transcript is available for this meeting yet.', 409));
    return;
  }
  res.json({ transcript: meeting.transcript });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status === 500) console.error(error);
  res.status(status).json({ error: status === 500 ? 'Unexpected server error.' : error.message });
});

function send(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function broadcast(roomId, payload, exceptSocket) {
  for (const socket of clientsByMeeting.get(roomId) || []) {
    if (socket !== exceptSocket) send(socket, payload);
  }
}

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname !== '/ws' || !meetings.has(url.searchParams.get('room'))) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  webSocketServer.handleUpgrade(request, socket, head, webSocket => {
    webSocketServer.emit('connection', webSocket, request, url.searchParams.get('room'));
  });
});

webSocketServer.on('connection', (socket, request, roomId) => {
  const meeting = meetings.get(roomId);
  if (!meeting) {
    socket.close(1008, 'Unknown meeting room');
    return;
  }
  const clients = clientsByMeeting.get(roomId) || new Set();
  clients.add(socket);
  clientsByMeeting.set(roomId, clients);
  send(socket, { type: 'transcript:snapshot', transcript: meeting.transcript || '', status: meeting.status });

  socket.on('message', raw => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      send(socket, { type: 'error', error: 'Invalid room message.' });
      return;
    }
    if (message.type === 'join') {
      socket.participantName = String(message.name || 'Participant').slice(0, 80);
      broadcast(roomId, { type: 'participant:joined', name: socket.participantName }, socket);
      return;
    }
    if (message.type === 'transcript' && typeof message.text === 'string') {
      const text = message.text.trim().slice(0, 2000);
      if (!text) return;
      const speaker = String(message.speaker || socket.participantName || 'Participant').slice(0, 80);
      const line = `${speaker}: ${text}`;
      meeting.transcript = `${meeting.transcript || ''}${meeting.transcript ? '\n' : ''}${line}`;
      broadcast(roomId, { type: 'transcript:entry', text, speaker }, socket);
      return;
    }
    if (message.type === 'meeting:end') {
      meeting.endedAt = new Date().toISOString();
      meeting.status = 'Processing transcript';
      broadcast(roomId, { type: 'meeting:ended', endedAt: meeting.endedAt }, socket);
      return;
    }
    send(socket, { type: 'error', error: 'Unsupported room message.' });
  });

  socket.on('close', () => {
    clients.delete(socket);
    if (clients.size === 0) clientsByMeeting.delete(roomId);
  });
});

server.listen(port, () => {
  console.log(`MeetFlow listening on port ${port}`);
});
