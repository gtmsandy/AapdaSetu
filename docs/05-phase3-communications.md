# Phase 3: Communications and field collaboration

## What was built

- **Messages** to everyone, to groups, or to chosen people. There are three kinds:
  - **Message**: normal chat. You can ask for an acknowledgement.
  - **Order**: only commanders and the owner can send one. Every recipient is asked to acknowledge.
  - **Alert**: anyone can raise one. It is always emergency priority and always needs acknowledging.
- **Honest states.** A message is *pending* in your browser, *failed* if it never reached the server (you get Retry and Discard), or *accepted* once the server has it. After that, each recipient moves to *delivered* when **their device** confirms it has the message, and to *acknowledged* when **they** press Acknowledge. The sender sees a count ("delivered 2/3 · acknowledged 1/3") and a per-person list.
- **Quick messages** ("Need backup here", "Area clear", …) fill the box with one tap. **Orders and alerts waiting for you** are pinned above the map with a big Acknowledge button. An optional **warning tone** can be switched on.
- **Field reports.** Each report has a note, up to 4 photos or short videos (the phone's rear camera opens directly), and a location: your GPS, your SIM position, or a point picked on the map. A report can also name a drone and a map item. Photos are shrunk in the browser to 1600 px before upload. Reports can be shared with everyone or with one group, and appear on the map.
- **Drone view requests.** "Look at this place / this person / this crew", optionally naming a drone (otherwise "any drone, operators decide"). The lifecycle is *open → assigned → accepted → looking now → done*, with *cancel* and *hand back*. Only drone operators (or commanders) can take a request. **It never sends anything to a drone.** It is a task for a human operator.

## How it works

- **Recipients are frozen at send time.** Each message stores who it went to. Joining a group later does not reveal old messages. Broadcasts are the exception: someone who joins late sees standing orders and can acknowledge them.
- **Delivery comes from the device, not the server.** The browser sends `incident:receipt` over its socket once a message is in its own state. It does this again after every reconnect until the server confirms. The server ignores receipts from the sender or from anyone who cannot see the message.
- **Privacy everywhere.** The same rule is applied to the HTTP history, the snapshot, the live socket, the replay after reconnect, and the attachment download. People outside a private message get a **placeholder** (`type: redacted`, same sequence number, no content, no sender). Their event stream stays gap-free, so they don't keep resyncing, and they learn nothing. Reviewers see everything (for the after-action record).
- **Retries never duplicate.** Every message, report and request carries a client-made `clientId`. Sending the same one again returns the original (the database enforces this with a unique index). This is why the outbox can safely resend after an outage.
- **Uploads.** The body is read only after the session is checked. The file must really be the type it claims (magic bytes). Size limits are 10 MB for photos and 30 MB for videos. Files are stored on disk (a Docker volume) with their SHA-256. They are served with `nosniff`, a sandbox CSP and `no-store`. Until a file is attached to a report, only its uploader can fetch it.
- **Database rules (migration 0006).**
  - Messages, reports and attachments can only be added, never changed or deleted.
  - Receipts can only move forward.
  - Requests are never deleted, can't change after done/cancelled, and each change must be exactly the next version.
  - Everything is frozen when the incident closes.

## Simplifications (documented, not hidden)

- **Videos are stored as recorded.** There is no server-side transcoding or thumbnailing, so a phone's MOV may not play in every desktop browser.
- **No end-to-end encryption.** The server can read messages; it is the system of record.
- **Delivered means "the AapdaSetu page on their device has it".** It does not mean the person read it. That is what Acknowledge is for.
- **The warning tone** uses the browser's audio. Browsers allow sound only after the user turns it on. It was not checked by ear in testing.
- **The alert is a pinned banner, not a full-screen takeover.**

## Evidence

- **Tests:**
  - Backend 61, 19 of them new in `comms.test.ts`: truthful states, receipts over the socket, idempotent concurrent sends, order permissions, group/direct privacy across HTTP, snapshot, history and socket (with placeholders keeping history gap-free), frozen recipients, late joiners and broadcasts, reviewers, uploads (wrong type, fake content, no session, someone else's file, group-only photo), closed incidents, the request state machine, and database triggers.
  - Frontend 34: reducer receipts, recipient-only rows, redacted placeholders, request versions, and photo sizing rules.
  - Simulator 13 and protocol 2.
  - Typecheck is clean.
- **Browser checks:** owner on `localhost:4410` and Ravi on `127.0.0.1:4410`; Meera (police) and Kiran (drone operator) driven through the API.
  - An order to the Fire group reached Ravi and was delivered within a second. Meera and Kiran got no messages, a gap-free history, two placeholders, and no text. When Ravi pressed Acknowledge, the owner's view went to "acknowledged 1/1" live.
  - A message to offline Meera stayed "delivered 0/1". An order to Ravi while his tab was closed stayed 0/1, then went to 1/1 when he reopened it.
  - **Real outage.** With the backend container stopped, an order showed "Not sent" and the link said Disconnected. After restart, the outbox resent it once by itself, about 2 s after reconnecting. The server had exactly one copy and the UI matched the server.
  - **Field report.** A 4.7 MB 3000×2000 image became a 1600×1067 JPEG. It showed with its SIM location and drone-1 for the owner, on the map, and in the feed. Meera could fetch it; without a session the request got 401.
  - **View request.** Ravi picked a point on the map. Meera got 403 trying to accept it. Kiran accepted, a stale start got 409, then Kiran started. Ravi's screen showed "Looking now · with Kiran" live.
  - **Phone width (375 px).** No sideways scrolling, and large camera and share buttons.

## Bugs found and fixed during this phase

1. **Private events caused resync storms.** People outside the audience saw a sequence gap after every private message and reloaded the whole snapshot. Fixed with content-free placeholders.
2. **A stale snapshot could wipe newer state.** After a reconnect, a live event could arrive before the catch-up batch. That triggered a refresh, and the slower refresh response then overwrote newer state, so an accepted message disappeared from the owner's list (found in the outage test). Fixed: a snapshot older than what the page already has is ignored. Re-tested through the UI.
3. **Leftover upload bytes.** A refused upload (no session) left its unread bytes on the keep-alive connection, which could break the next request on it. Fixed by closing the connection whenever an upload is refused early.

## Likely interview questions

1. **How do you know a message was delivered?** The server never decides that. The recipient's page reports it over its socket after it has the message, and repeats this after reconnects until confirmed. "Accepted" (the server has it) is shown separately.
2. **What stops a police officer reading the fire crew's channel?** Recipients are fixed when the message is sent. Every way out of the server checks against that list: history, snapshot, live socket, replay and file download. People outside it get only a numbered placeholder.
3. **Why send placeholders at all?** Each person's stream is numbered without gaps, so a missing number means "I missed something, reload". Without placeholders, every private message would make everyone else reload.
4. **The network drops while I send an order. Can it arrive twice?** No. The order carries an id made on the phone, and the server returns the original for a repeat. The outbox resends only failures it knows are temporary (network or 5xx).
5. **Why shrink photos on the phone?** Field connections are weak. A 1600 px JPEG is usually a few hundred KB instead of several MB, and that is still plenty to see smoke or a blocked road.
6. **Does a drone request fly the drone?** No. It is a task for a human operator. AapdaSetu never sends drone commands; that stays in the cockpit.
