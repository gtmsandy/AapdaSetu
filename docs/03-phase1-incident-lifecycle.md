# Phase 1: Incident lifecycle, access and groups

## What was built

- **Owner workspace** (`/owner`): the owner signs in with the access key from `.env`, starts an incident (type, location, attached drones) and enters it.
- **Invite links** (participant and reviewer): a 256-bit random token per link, shown as a link and a QR code. Only the SHA-256 hash is stored. A wrong, revoked or expired link always gets the same 404, so a guesser learns nothing.
- **Guest join** (`/join/:token`): name plus profile (firefighter, police, paramedic and so on), no account and no install. Join is idempotent: a double-click or a retry gives one participant, not two.
- **Sessions**: HttpOnly, SameSite=Strict cookies, scoped to a single incident. Every write needs a CSRF header and an allowed Origin. Login and join are rate-limited.
- **Live incident page** (`/i/:id`): roster with presence, groups, activity feed, invite panel (owner), close and leave.
- **Roles and groups**: owner, commander, participant, reviewer, enforced on the server. Profiles are only labels. Groups are suggested from profiles (Fire, Police, Medical...) and commanders can edit them.
- **Close**: records who was still connected, revokes live sessions, disconnects sockets, and turns the incident read-only. Reviewer links keep working.
- **Review page** (`/review/:id`): read-only record (timeline, roster, duration).

## How it works

- Every change is an **event** in `incident_events` with a gap-free sequence number (`seq`) per incident. The number is allocated while the incident row is locked, so two writers can never take the same number.
- Clients load a **snapshot**, then apply live events. If a client reconnects, it sends its last `seq` and the server sends only what it missed (up to 500; beyond that the client reloads the snapshot). The client ignores any `seq` it already has, so nothing is shown twice.
- **Database triggers** make events append-only and freeze a closed incident. This holds even if the application code has a bug.
- **Lock order**: every writer locks the incident row first. This removed a deadlock between "member connected" and "close" that showed up in testing.
- **Restart reconciliation**: a crashed backend never records its sockets closing. At boot the server now records `member.disconnected` (reason `server_restart`, time flagged approximate) for anyone still marked online.

## Evidence

- Tests: backend 27, simulator 13, frontend 17, protocol 2, all passing; typecheck clean.
- Browser, two origins (owner on `localhost:4410`, guest on `127.0.0.1:4410` at mobile size): join with double-click gave exactly one member. Both rosters showed "2 in · 2 online". After a backend stop and start, the guest showed "Disconnected · reconnecting" and recovered in 755 ms.
- The restart test exposed duplicate `connected` events. The fix is covered by a test and checked again on a real restart (the log shows "recorded 1 disconnection(s) left over from the previous run").

## Not done yet (tracked)

- Blocking video (WHEP) after close or for another incident: Phase 2/4, with MediaMTX HTTP auth.
- Roster showing "you are disconnected" from the viewer's side: Phase 4 freshness.
- Join time on a throttled phone: measured by SentinelQA in Phase 7.
- Restricting `/api/control` and the production reverse proxy: Phase 10.

## Likely interview questions

1. **Why not JWTs for guests?** Each session must be revocable right away when an incident closes. A server-side session row (stored as a hash) can be revoked; a JWT stays valid until it expires.
2. **Why hash invite tokens?** If the database leaks, the hashes cannot be used as links.
3. **How do you avoid duplicate participants?** The client sends a per-tab join key, and a unique index on (incident, join key) plus `ON CONFLICT DO NOTHING` makes the join idempotent.
4. **How does a client know it missed something?** Sequence numbers are gap-free. If the next event isn't `lastSeq + 1`, the client knows it has a gap and resyncs.
5. **What happens if the server crashes?** Clients reconnect with their last `seq` and catch up. The server records the disconnections it missed at boot, so the record never shows someone "connected" twice in a row.
6. **Why the incident-row lock?** It allocates `seq` without gaps and gives every writer the same lock order, which prevents deadlocks.
7. **How is CSRF handled with cookies?** SameSite=Strict, a custom header that a cross-site form cannot send, and an Origin allowlist.
