# MeetFlow demo application

A standalone, responsive MeetFlow application based on the requirements in the parent folder's `Answers.html`, `Builder.html`, and `Guidelines.html`.

## Run locally

Open `index.html` in a modern browser, or serve this folder with a local static web server:

```powershell
python -m http.server 4174
```

Then visit `http://localhost:4174`.

## Test the meeting flow

- Click **New meeting**, add a title and date, and create the generated room link.
- Join the room and allow microphone access. Browser speech recognition produces the transcript as you speak; no transcript paste is needed.
- Click **End meeting & analyze** to summarize the captured speech and suggest action items.
- Review the source excerpts, edit suggested owners/deadlines, and confirm only the tasks you want.
- Use the meeting, action item, and insights pages to track the result.

## Included

- Overview dashboard for meetings, action items, completion, and overdue work.
- Generated local room links and a microphone-based meeting test flow.
- Editable owner and deadline suggestions with source excerpts and a review gate.
- Meeting list, task search/filter, status updates, and execution insights.
- Browser-local persistence using `localStorage`.

## Demo limitations and privacy

This is a front-end demo, not a real multi-person conferencing service or connected AI backend. The generated link opens this app's local room; it does not connect another device or attendee. A shared multi-user meeting needs a backend and a conferencing provider.

Automatic transcript capture requires a browser with the Web Speech API (for example, current Chrome or Edge), microphone permission, and a working speech-recognition service. The browser may send audio to its own speech service for transcription. Do not speak confidential content unless that processing is approved. MeetFlow's post-meeting summary and task suggestions use local heuristics; verify them before confirming. No transcript is sent to a MeetFlow server, and no external assignment or notification is sent.

The app stores its workspace in this browser's `localStorage`. Clearing the site's browser storage removes saved workspace data.
