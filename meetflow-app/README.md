# MeetFlow

MeetFlow turns meeting conversations into reviewed summaries and action items. It uses Jitsi Meet for calls and a small Node.js server for shared room links and live captions.

## Run locally

Use Node.js 20 or newer. From this folder, install dependencies and start the app:

```powershell
npm install
npm start
```

Open `http://localhost:4174`. Do not use a static-only server: the app needs `server.js` for shared room links and live caption relay.

## Create and share a meeting

1. Select **New meeting** and enter the title, date, optional start time, duration, attendee names, and description.
2. Share the generated MeetFlow room link with attendees.
3. Join the Jitsi call from the MeetFlow room. Each attendee can join using the same shared link.
4. End the call in MeetFlow to analyze the captions.
5. Review the summary and suggested action items, edit owners/deadlines, and confirm the tasks to add them to the local workspace.

On first use, MeetFlow asks for a local profile name and uses it for the greeting, profile avatar, and attendee name. You can change it with the profile button. This is browser-local personalization, not account authentication; names are not synced across browsers and meetings are not protected by a user login.

## Meeting platform

Jitsi is ready without external API credentials. The app does not currently offer Google Meet or Zoom integrations.

## Deploy to Render

Render is the recommended host because the live room caption relay uses WebSockets. Vercel's standard serverless functions do not support this persistent WebSocket workflow.

Use the repository's `render.yaml` Blueprint: in Render, choose **New → Blueprint**, connect this GitHub repository, and apply the `meetflow` service. The Blueprint sets the root directory, Node start command, and health check; no provider credentials are needed.

After deployment, share the service's HTTPS URL, not a localhost URL. Keep the service to one instance: current meeting sessions and live captions are held in server memory and are lost on restart or deploy. Horizontal scaling requires shared persistence and pub/sub, which this demo does not include.

## Captions, privacy, and limitations

- Jitsi uses each attendee's browser speech-recognition service. Every attendee must open the MeetFlow room link, join the same Jitsi call, and grant the necessary microphone and speech-recognition permissions. Browser speech-recognition services may process audio outside this server; obtain participants' consent and do not transcribe confidential conversations without approval.
- Room links are bearer links: anyone who has one can open the room. There is no user authentication or access-control layer.
- Meetings and live transcript state are in server memory. Confirmed tasks and the browser workspace are saved in that browser's `localStorage`; they are not synchronized between attendees' browsers.
- Summary and action-item suggestions are heuristic, not authoritative. Review the source and verify every suggested task before confirming it.
