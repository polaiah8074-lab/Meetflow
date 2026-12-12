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

class IntegrationError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function publicMeeting(meeting) {
  const { providerSpaceName, providerMeetingId, providerMeetingUuid, ...safeMeeting } = meeting;
  return safeMeeting;
}

function requireEnvironment(names, provider) {
  const missing = names.filter(name => !process.env[name]);
  if (missing.length) {
    throw new IntegrationError(`${provider} integration is not configured. Set ${missing.join(', ')} in the server environment.`, 503);
  }
}

async function readJsonResponse(response, provider) {
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new IntegrationError(`${provider} returned an invalid response.`);
    }
  }
  if (!response.ok) {
    const message = payload.error_description || payload.message || payload.error?.message;
    throw new IntegrationError(`${provider} request failed (${response.status})${message ? `: ${message}` : '.'}`, response.status >= 400 && response.status < 500 ? 400 : 502);
  }
  return payload;
}

async function getGoogleAccessToken() {
  requireEnvironment(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'], 'Google Meet');
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
    grant_type: 'refresh_token'
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  const token = await readJsonResponse(response, 'Google OAuth');
  return token.access_token;
}

async function createGoogleMeeting() {
  const accessToken = await getGoogleAccessToken();
  const response = await fetch('https://meet.googleapis.com/v2/spaces', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      config: {
        accessType: 'OPEN',
        artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: 'ON' } }
      }
    })
  });
  const space = await readJsonResponse(response, 'Google Meet');
  if (!space.name || !space.meetingUri) {
    throw new IntegrationError('Google Meet did not return a meeting link.');
  }
  return { callUrl: space.meetingUri, providerSpaceName: space.name };
}

async function getGoogleTranscript(meeting) {
  const accessToken = await getGoogleAccessToken();
  const headers = { authorization: `Bearer ${accessToken}` };
  const filter = `space.name = "${meeting.providerSpaceName}"`;
  const recordsResponse = await fetch(`https://meet.googleapis.com/v2/conferenceRecords?filter=${encodeURIComponent(filter)}`, { headers });
  const records = await readJsonResponse(recordsResponse, 'Google Meet transcript');
  const conferenceRecord = records.conferenceRecords?.[0];
  if (!conferenceRecord) {
    throw new IntegrationError('Google Meet has not published a conference record yet. Confirm that Meet transcription is enabled, then retry.', 409);
  }
  const transcriptResponse = await fetch(`https://meet.googleapis.com/v2/${conferenceRecord.name}/transcripts`, { headers });
  const transcripts = await readJsonResponse(transcriptResponse, 'Google Meet transcript');
  const transcript = transcripts.transcripts?.find(item => item.state === 'FILE_GENERATED');
  if (!transcript) {
    throw new IntegrationError('Google Meet transcript is not ready yet. Wait for Meet to finish processing, then retry.', 409);
  }
  const entries = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ pageSize: '100' });
    if (pageToken) query.set('pageToken', pageToken);
    const entriesResponse = await fetch(`https://meet.googleapis.com/v2/${transcript.name}/entries?${query}`, { headers });
    const page = await readJsonResponse(entriesResponse, 'Google Meet transcript');
    entries.push(...(page.transcriptEntries || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return entries.map(entry => entry.text).filter(Boolean).join('\n');
}

async function getZoomAccessToken() {
  requireEnvironment(['ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'], 'Zoom');
  const basic = Buffer.from(`${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`).toString('base64');
  const query = new URLSearchParams({ grant_type: 'account_credentials', account_id: process.env.ZOOM_ACCOUNT_ID });
  const response = await fetch(`https://zoom.us/oauth/token?${query}`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}` }
  });
  const token = await readJsonResponse(response, 'Zoom OAuth');
  return token.access_token;
}

async function createZoomMeeting(title) {
  const accessToken = await getZoomAccessToken();
  const response = await fetch('https://api.zoom.us/v2/users/me/meetings', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      topic: title,
      type: 1,
      settings: { auto_recording: 'cloud' }
    })
  });
  const meeting = await readJsonResponse(response, 'Zoom');
  if (!meeting.id || !meeting.join_url) {
    throw new IntegrationError('Zoom did not return a meeting link.');
  }
  return { callUrl: meeting.join_url, providerMeetingId: String(meeting.id), providerMeetingUuid: meeting.uuid };
}

function stripVtt(text) {
  return text
    .replace(/^WEBVTT[^\n]*\n/gm, '')
    .replace(/^\d+\s*$/gm, '')
    .replace(/^\d{2}:\d{2}:\d{2}[.,]\d{3}\s+-->\s+.*$/gm, '')
    .replace(/<v[^>]*>|<\/v>|<[^>]+>/g, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

async function getZoomTranscript(meeting) {
  const accessToken = await getZoomAccessToken();
  const response = await fetch(`https://api.zoom.us/v2/meetings/${encodeURIComponent(meeting.providerMeetingId)}/recordings`, {
    headers: { authorization: `Bearer ${accessToken}` }
  });
  const recording = await readJsonResponse(response, 'Zoom cloud recording');
  const transcriptFile = recording.recording_files?.find(file =>
    file.file_type === 'TRANSCRIPT' || file.recording_type === 'audio_transcript' || file.file_extension?.toLowerCase() === 'vtt'
  );
  if (!transcriptFile?.download_url) {
    throw new IntegrationError('Zoom transcript is not ready or cloud audio transcription is not enabled. Wait for processing, check Zoom recording settings, then retry.', 409);
  }
  const transcriptResponse = await fetch(transcriptFile.download_url, {
    headers: { authorization: `Bearer ${accessToken}` }
  });
  if (!transcriptResponse.ok) {
    throw new IntegrationError(`Zoom transcript download failed (${transcriptResponse.status}).`, 502);
  }
  const transcript = stripVtt(await transcriptResponse.text());
  if (!transcript) {
    throw new IntegrationError('Zoom returned an empty transcript.', 409);
  }
  return transcript;
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    providers: {
      jitsi: true,
      googleMeet: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN),
      zoom: Boolean(process.env.ZOOM_ACCOUNT_ID && process.env.ZOOM_CLIENT_ID && process.env.ZOOM_CLIENT_SECRET)
    }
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
      throw new IntegrationError('Provide a meeting title (up to 120 characters) and a valid meeting date.', 400);
    }
    if (typeof startTime !== 'string' || (startTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) ||
        typeof duration !== 'string' || !['15', '30', '45', '60', '90'].includes(duration) ||
        typeof description !== 'string' || description.length > 500) {
      throw new IntegrationError('Provide a valid start time, meeting duration, and description (up to 500 characters).', 400);
    }
    if (!['jitsi', 'google', 'zoom'].includes(provider)) {
      throw new IntegrationError('Choose Jitsi, Google Meet, or Zoom.', 400);
    }
    const id = crypto.randomUUID();
    const roomName = `meetflow-${id.replace(/-/g, '')}`;
    let providerDetails = {};
    if (provider === 'jitsi') {
      providerDetails = { callUrl: `https://meet.jit.si/${roomName}` };
    } else if (provider === 'google') {
      providerDetails = await createGoogleMeeting();
    } else {
      providerDetails = await createZoomMeeting(title.trim());
    }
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
      callUrl: providerDetails.callUrl,
      providerSpaceName: providerDetails.providerSpaceName,
      providerMeetingId: providerDetails.providerMeetingId,
      providerMeetingUuid: providerDetails.providerMeetingUuid,
      transcript: '',
      status: 'Scheduled',
      candidates: [],
      createdAt: new Date().toISOString()
    };
    meetings.set(id, meeting);
    res.status(201).json(publicMeeting(meeting));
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
  res.json(publicMeeting(meeting));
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

app.post('/api/meetings/:id/transcript', async (req, res, next) => {
  try {
    const meeting = meetings.get(req.params.id);
    if (!meeting) {
      throw new IntegrationError('Meeting not found.', 404);
    }
    if (meeting.provider === 'google') {
      meeting.transcript = await getGoogleTranscript(meeting);
    } else if (meeting.provider === 'zoom') {
      meeting.transcript = await getZoomTranscript(meeting);
    } else {
      meeting.transcript = meeting.transcript || '';
    }
    if (!meeting.transcript.trim()) {
      throw new IntegrationError('No transcript is available for this meeting yet.', 409);
    }
    broadcast(req.params.id, { type: 'transcript:ready', transcript: meeting.transcript });
    res.json({ transcript: meeting.transcript });
  } catch (error) {
    next(error);
  }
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
