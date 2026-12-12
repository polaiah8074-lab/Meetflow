# MeetFlow

MeetFlow turns meeting conversations into reviewed summaries and action items. It supports Jitsi Meet, Google Meet, and Zoom through a small Node.js server.

## Run locally

Use Node.js 20 or newer. From this folder, install dependencies and start the app:

```powershell
npm install
npm start
```

Open `http://localhost:4174`. Do not use a static-only server: the app needs `server.js` for shared room links, live caption relay, and provider integrations.

## Create and share a meeting

1. Select **New meeting**, enter the title, date, optional start time, duration, attendee names, and description, then choose a provider.
2. Share the generated MeetFlow room link with attendees.
3. Join the call. For Google Meet or Zoom, MeetFlow opens the provider's meeting in a separate tab.
4. End the Jitsi call in MeetFlow, or leave the Google Meet/Zoom call in its tab and then choose **Finish & import transcript**.
5. If a Google Meet/Zoom transcript is still processing, use **Retry transcript import** later.
6. Review the summary and suggested action items, edit owners/deadlines, and confirm the tasks to add them to the local workspace.

On first use, MeetFlow asks for a local profile name and uses it for the greeting, profile avatar, and attendee name. You can change it with the profile button. This is browser-local personalization, not account authentication; names are not synced across browsers and meetings are not protected by a user login.

## Provider setup

Jitsi is available without API credentials. Google Meet and Zoom require server-side credentials configured as environment variables. Copy `.env.example` to `.env` for local development and fill in the values there; never put secrets in frontend code or commit `.env`.

### Google Meet

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN`. Configure the OAuth client and account with Google Meet API access and the required authorization. MeetFlow requests automatic transcription when creating a meeting space. Transcripts are only returned if the Google account, Workspace policy, and meeting settings allow them; processing may take time.

### Zoom

Set `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, and `ZOOM_CLIENT_SECRET` for a Zoom Server-to-Server OAuth app with meeting creation and cloud recording access. Enable cloud recording and audio transcription for the account. MeetFlow starts a cloud recording and imports the transcript when Zoom makes it available.

Check `GET /api/health` to see which providers have their required environment variables configured. This does not verify that the credentials or account permissions are valid.

## Deploy to Render

Render is the recommended host because the live room caption relay uses WebSockets. Vercel's standard serverless functions do not support this persistent WebSocket workflow.

Use the repository's `render.yaml` Blueprint: in Render, choose **New → Blueprint**, connect this GitHub repository, and apply the `meetflow` service. The Blueprint sets the root directory, Node start command, health check, and prompts for optional Google/Zoom credentials.

After deployment, share the service's HTTPS URL, not a localhost URL. Keep the service to one instance: current meeting sessions and live captions are held in server memory and are lost on restart or deploy. Horizontal scaling requires shared persistence and pub/sub, which this demo does not include.

## Captions, privacy, and limitations

- Jitsi uses each attendee's browser speech-recognition service. Every attendee must open the MeetFlow room link, join the same Jitsi call, and grant the necessary microphone and speech-recognition permissions. Browser speech-recognition services may process audio outside this server; obtain participants' consent and do not transcribe confidential conversations without approval.
- Google Meet and Zoom transcripts are created by those platforms, not by MeetFlow. Their account policies, permissions, recording/transcription settings, and processing times apply.
- Room links are bearer links: anyone who has one can open the room. There is no user authentication or access-control layer.
- Meetings and live transcript state are in server memory. Confirmed tasks and the browser workspace are saved in that browser's `localStorage`; they are not synchronized between attendees' browsers.
- Summary and action-item suggestions are heuristic, not authoritative. Review the source and verify every suggested task before confirming it.
