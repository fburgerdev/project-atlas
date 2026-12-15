# Connecting Gmail and Google Calendar

When Atlas lists Chronos as installed or runs it locally, Hestia reads and changes the calendar through Chronos. Gmail keeps its own connection. Set `CHRONOS_URL` to a loopback service URL for a standalone installation, or set `"chronos": false` in Hestia's config to use its direct Google calendar connection. Both services use `CHRONOS_SERVICE_KEY` or the file Chronos provisions at `~/.config/atlas/chronos.key` (`CHRONOS_KEY_FILE` overrides the path).

Chronos combines Athena’s work events with its own calendar. It publishes upcoming dated events to Google, including tentative ones. It never imports changes from Google. Update Brain queues requests for Chronos. If delivery is uncertain, Hestia opens a thread with the available evidence and recommends checking the calendar before trying again. Its calendar tools stay read-only until you reply.

The app signs in to Google as you, through a Google Cloud project that belongs to you. Nobody else is involved, and it costs nothing. Setting it up takes about ten minutes, once. Google renames its console pages now and then, so a label below may read slightly differently.

## Answering a choice of meeting times

In a personal Gmail thread with Chronos connected, ask Hestia to prepare a scheduling reply for the proposed times. **Review times** shows the reply for each option in Berlin time. Check the recipients, attachments and any overlaps. Tentative events leave a time available.

**Choose & Send** saves one appointment with the mail subject as its title and sends the selected reply. It sends no guest invitations. Chronos can still be waiting to publish the booking to Google. If booking is unconfirmed, retry that same choice. If the appointment is saved and delivery is uncertain, use **Check Sent**. Hestia asks before taking a duplicate risk. If the appointment has since moved or disappeared, check the calendar and prepare a fresh reply.

## What threads can do afterwards

- Threads can download a mail's attachments onto their own workbench, to read them, fill them in or show them to you. One goes into the vault's `Files/` only when you ask for it in the thread; the brain update files it. Reading mail already covers attachments, so there is nothing to connect again.
- Threads can search and read your mail, read your calendar, and add an entry to it. Entries they add are orange (Pumpkin) and can carry a Google Meet link. Guests are invited only when you ask for it in the thread: Google then mails them the invitation, and the thread gets a note saying who was invited.
- A mail Claude writes gets two buttons: **Put in Gmail** (a draft) and **Send** (after one confirmation). Only your click uses them.
- Sending a reply archives its conversation in Gmail (out of the inbox, still in All Mail; an answer brings it back) and closes the thread in the app.
- "Update brain" also reads the mail that arrived and went out since the last update.

Claude has no tool for saving drafts, sending mail, deleting anything or inviting people, so a thread cannot do those, whatever it is told. Sending exists only behind the Send button.

## Steps

1. Open https://console.cloud.google.com and create a project (any name, for example "Inbox").
2. **Enable two APIs**: under "APIs & Services" → "Library", search for and enable **Gmail API** and **Google Calendar API**.
3. **Consent screen**: under "APIs & Services" → "OAuth consent screen" (or "Google Auth Platform"), choose **External**, give the app a name and your mail address. Add your own Google address under **Test users**.
4. **Publish it**: on the same page, set the publishing status to **In production**. You do not need to submit it for verification. Without this step Google signs you out every seven days.
5. **Create the client**: under "Credentials" → "Create credentials" → "OAuth client ID", type **Web application**. Under "Authorized redirect URIs" add:
   - `http://localhost:4317/auth/google/callback`
   - if you run the app on the Pi: `https://<the Pi's tailnet name>/auth/google/callback` as well
6. Copy the **client ID** and **client secret** into `config.json` in the app's data folder:
   ```json
   "google": { "clientId": "….apps.googleusercontent.com", "clientSecret": "…" }
   ```
7. Restart the app. Open **Settings** (top right) → **Connections** and press **Connect Google**. Sign in with the account that holds your mail (if you have several, the one the others forward into).
8. Google shows a warning that the app is not verified. That is expected for your own project: choose "Advanced" → "Go to … (unsafe)", then tick every permission Google lists (mail, drafts, managing mail, calendar entries).

Connections now shows "connected". Every new turn in every thread can use mail and calendar.

## Good to know

- The sign-in is kept in `google-token.json` in the app's data folder. "Disconnect" in Connections deletes it. To withdraw access on Google's side as well: https://myaccount.google.com/permissions.
- A mail is a file in its thread. You can edit it there, and every version is kept, yours and Claude's.
- If a thread reports that Google refused the sign-in, connect again in Connections.
- A sign-in from before 17-11-2026 cannot archive. Connections then shows **Connect Google again**; press it and allow everything.
