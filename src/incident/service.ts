import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { mutant } from '../mutations.js';
import type { GroupDTO, IncidentDTO, IncidentSnapshotDTO, InvitationDTO, MemberDTO } from '@cockpit/protocol';
import type { Db, Tx } from '../db/client.js';
import { isArchiveViolation } from '../db/client.js';
import { groupMembers, groups, incidentDrones, incidents, invitations, members, sessions } from '../db/schema.js';
import { EventBus, recordEvent, type RecordedEvent, type RecordInput } from './events.js';
import { can, type Action, type Profile, type Role, SELF_SELECTABLE, SUGGESTED_GROUP } from './profiles.js';
import { hashToken, newToken } from './tokens.js';
import { latestLocations, loadAnnotations } from './map.js';

export class AppError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

type IncidentRow = typeof incidents.$inferSelect;
type MemberRow = typeof members.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;

export interface Principal {
  incident: IncidentRow;
  member: MemberRow;
  session: SessionRow;
}

const HOUR = 3600_000;
export const SESSION_TTL: Record<Role, number> = {
  owner: 24 * HOUR,
  commander: 24 * HOUR,
  participant: 12 * HOUR,
  reviewer: 7 * 24 * HOUR,
};

export interface ServiceOptions {
  db: Db;
  bus: EventBus;
  /** Drone ids known to the simulator, for validating attachments. */
  knownDrones: () => Promise<string[]>;
  now?: () => Date;
}

export class IncidentService {
  private db: Db;
  private bus: EventBus;
  private now: () => Date;

  constructor(private opts: ServiceOptions) {
    this.db = opts.db;
    this.bus = opts.bus;
    this.now = opts.now ?? (() => new Date());
  }

  /**
   * Run a transaction that records events; publish them only after commit.
   *
   * Lock order: every writer to an existing incident locks its `incidents` row
   * FIRST. Seq allocation needs that lock anyway, so taking it up front gives all
   * writers one global order and rules out deadlocks (a presence update and a
   * close used to deadlock: member row then incident row vs the reverse).
   */
  /** Other modules add their part of the snapshot (messages, observations, …) in the same read transaction. */
  snapshotExtras: ((tx: Tx, p: Principal) => Promise<Partial<IncidentSnapshotDTO>>)[] = [];

  /** Run fn in a transaction holding the incident row lock; publish recorded events after commit. */
  async write<T>(
    incidentId: string | null,
    fn: (tx: Tx, rec: (incidentId: string, e: RecordInput) => Promise<RecordedEvent>) => Promise<T>
  ): Promise<T> {
    const recorded: RecordedEvent[] = [];
    try {
      const result = await this.db.transaction(async (tx) => {
        if (incidentId) await tx.select({ id: incidents.id }).from(incidents).where(eq(incidents.id, incidentId)).for('update');
        return fn(tx, async (incidentId, e) => {
          const ev = await recordEvent(tx, incidentId, e);
          recorded.push(ev);
          return ev;
        });
      });
      this.bus.publish(recorded);
      return result;
    } catch (e) {
      if (isArchiveViolation(e)) throw new AppError(409, 'incident_closed', 'The incident is closed and its record is read-only.');
      throw e;
    }
  }

  // ---------------------------------------------------------------- authz

  /** Closed incidents are read-only for everyone: only history.read survives. */
  assertCan(p: Principal, action: Action): void {
    if (p.incident.status === 'closed' && action !== 'history.read') {
      throw new AppError(409, 'incident_closed', 'The incident is closed.');
    }
    if (!can(p.member.role as Role, action)) throw new AppError(403, 'forbidden', `Not allowed: ${action}`);
  }

  // ---------------------------------------------------------------- incidents

  async createIncident(input: {
    title: string;
    type: string;
    location: { latitude: number; longitude: number; label?: string | null };
    drones: string[];
    ownerName: string;
  }): Promise<{ incident: IncidentRow; owner: MemberRow; sessionToken: string }> {
    const known = new Set(await this.opts.knownDrones());
    const drones = [...new Set(input.drones)];
    const unknown = drones.filter((d) => !known.has(d));
    if (unknown.length) throw new AppError(400, 'unknown_drone', `Unknown drone(s): ${unknown.join(', ')}`);

    return this.write(null, async (tx, rec) => {
      const [incident] = await tx
        .insert(incidents)
        .values({
          title: input.title,
          type: input.type,
          locationLat: input.location.latitude,
          locationLon: input.location.longitude,
          locationLabel: input.location.label ?? null,
        })
        .returning();
      const [owner] = await tx
        .insert(members)
        .values({ incidentId: incident.id, displayName: input.ownerName, profile: 'owner', role: 'owner', joinKey: `owner:${incident.id}` })
        .returning();
      await rec(incident.id, {
        type: 'incident.created',
        actorMemberId: owner.id,
        payload: { title: incident.title, incidentType: incident.type, location: input.location, ownerName: owner.displayName },
      });
      await rec(incident.id, { type: 'member.joined', actorMemberId: owner.id, payload: memberPayload(owner) });
      for (const d of drones) {
        await tx.insert(incidentDrones).values({ incidentId: incident.id, deviceId: d });
        await rec(incident.id, { type: 'drone.attached', actorMemberId: owner.id, payload: { deviceId: d } });
      }
      await this.ensureSuggestedGroup(tx, rec, incident.id, owner);
      const sessionToken = await this.newSession(tx, incident.id, owner);
      const [fresh] = await tx.select().from(incidents).where(eq(incidents.id, incident.id));
      return { incident: fresh, owner, sessionToken };
    });
  }

  async listIncidents(): Promise<IncidentDTO[]> {
    const rows = await this.db.select().from(incidents).orderBy(desc(incidents.createdAt)).limit(200);
    return Promise.all(rows.map((r) => this.incidentDTO(r)));
  }

  async getIncident(id: string): Promise<IncidentRow | undefined> {
    if (!isUuid(id)) return undefined;
    const [row] = await this.db.select().from(incidents).where(eq(incidents.id, id));
    return row;
  }

  /** Operator re-enters an incident they own (fresh owner session). Read-only once closed. */
  async ownerEnter(incidentId: string): Promise<{ owner: MemberRow; sessionToken: string }> {
    const incident = await this.getIncident(incidentId);
    if (!incident) throw new AppError(404, 'not_found');
    const [owner] = await this.db.select().from(members).where(and(eq(members.incidentId, incidentId), eq(members.role, 'owner')));
    // Session rows are not archive-guarded, so a closed incident can still be reviewed by its owner.
    const sessionToken = await this.newSession(this.db as unknown as Tx, incidentId, owner);
    return { owner, sessionToken };
  }

  async closeIncident(p: Principal): Promise<void> {
    this.assertCan(p, 'incident.close');
    await this.write(p.incident.id, async (tx, rec) => {
      // write() already holds the incident row lock, so in-flight presence changes have
      // committed and are visible to the reads below.
      const counts = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(members)
        .where(and(eq(members.incidentId, p.incident.id), ne(members.role, 'reviewer')));
      // Sockets are cut after the record freezes, so record those disconnections now:
      // otherwise the closed record would show people as connected forever.
      const online = await tx.select().from(members).where(and(eq(members.incidentId, p.incident.id), eq(members.online, true)));
      for (const m of online) {
        await rec(p.incident.id, {
          type: 'member.disconnected',
          actorMemberId: m.id,
          payload: { memberId: m.id, displayName: m.displayName, reason: 'incident_closed' },
        });
      }
      await rec(p.incident.id, {
        type: 'incident.closed',
        actorMemberId: p.member.id,
        payload: { participants: counts[0]?.n ?? 0, durationMs: this.now().getTime() - p.incident.createdAt.getTime() },
      });
      const now = this.now();
      // Everything below must happen before the status flip: afterwards the triggers freeze the rows.
      await tx
        .update(invitations)
        .set({ revokedAt: now })
        .where(and(eq(invitations.incidentId, p.incident.id), eq(invitations.kind, 'participant'), isNull(invitations.revokedAt)));
      await tx.update(members).set({ online: false }).where(eq(members.incidentId, p.incident.id));
      if (!mutant('guest-after-close')) await tx
        .update(sessions)
        .set({ revokedAt: now, revokedReason: 'incident_closed' })
        .where(
          and(
            eq(sessions.incidentId, p.incident.id),
            isNull(sessions.revokedAt),
            inArray(sessions.memberId, tx.select({ id: members.id }).from(members).where(and(eq(members.incidentId, p.incident.id), ne(members.role, 'reviewer'))))
          )
        );
      await tx.update(incidents).set({ status: 'closed', closedAt: now, closedBy: p.member.id }).where(eq(incidents.id, p.incident.id));
    });
  }

  async attachDrone(p: Principal, deviceId: string, attach: boolean): Promise<void> {
    this.assertCan(p, 'drone.attach');
    if (attach && !(await this.opts.knownDrones()).includes(deviceId)) throw new AppError(400, 'unknown_drone');
    await this.write(p.incident.id, async (tx, rec) => {
      const [existing] = await tx
        .select()
        .from(incidentDrones)
        .where(and(eq(incidentDrones.incidentId, p.incident.id), eq(incidentDrones.deviceId, deviceId)));
      if (attach) {
        if (existing && !existing.detachedAt) return;
        if (existing) await tx.update(incidentDrones).set({ detachedAt: null, attachedAt: this.now() }).where(and(eq(incidentDrones.incidentId, p.incident.id), eq(incidentDrones.deviceId, deviceId)));
        else await tx.insert(incidentDrones).values({ incidentId: p.incident.id, deviceId });
        await rec(p.incident.id, { type: 'drone.attached', actorMemberId: p.member.id, payload: { deviceId } });
      } else {
        if (!existing || existing.detachedAt) return;
        await tx.update(incidentDrones).set({ detachedAt: this.now() }).where(and(eq(incidentDrones.incidentId, p.incident.id), eq(incidentDrones.deviceId, deviceId)));
        await rec(p.incident.id, { type: 'drone.detached', actorMemberId: p.member.id, payload: { deviceId } });
      }
    });
  }

  async activeDroneAttachments(): Promise<{ incidentId: string; deviceId: string }[]> {
    return this.db
      .select({ incidentId: incidentDrones.incidentId, deviceId: incidentDrones.deviceId })
      .from(incidentDrones)
      .innerJoin(incidents, eq(incidents.id, incidentDrones.incidentId))
      .where(and(isNull(incidentDrones.detachedAt), eq(incidents.status, 'active')));
  }

  async attachedDrones(incidentId: string): Promise<string[]> {
    const rows = await this.db
      .select({ d: incidentDrones.deviceId })
      .from(incidentDrones)
      .where(and(eq(incidentDrones.incidentId, incidentId), isNull(incidentDrones.detachedAt)));
    return rows.map((r) => r.d).sort();
  }

  // ---------------------------------------------------------------- invitations

  async createInvitation(p: Principal, kind: 'participant' | 'reviewer', label: string | null, ttlHours: number): Promise<{ invitation: InvitationDTO; token: string }> {
    // Reviewer links may be issued after close (review happens afterwards); participant links may not.
    if (kind === 'participant') this.assertCan(p, 'invite.manage');
    else if (p.member.role !== 'owner') throw new AppError(403, 'forbidden');
    const token = newToken();
    const expiresAt = new Date(this.now().getTime() + ttlHours * HOUR);
    const run = async (tx: Tx, rec?: (id: string, e: RecordInput) => Promise<RecordedEvent>) => {
      const [inv] = await tx
        .insert(invitations)
        .values({ incidentId: p.incident.id, tokenHash: hashToken(token), kind, label, createdBy: p.member.id, expiresAt })
        .returning();
      if (rec) await rec(p.incident.id, { type: 'invitation.created', actorMemberId: p.member.id, payload: { invitationId: inv.id, kind, label } });
      return { invitation: invitationDTO(inv), token };
    };
    // After close the event log is frozen, so a reviewer link is created without an event.
    if (p.incident.status === 'closed') return this.db.transaction((tx) => run(tx));
    return this.write(p.incident.id, (tx, rec) => run(tx, rec));
  }

  async revokeInvitation(p: Principal, invitationId: string): Promise<void> {
    this.assertCan(p, 'invite.manage');
    if (!isUuid(invitationId)) throw new AppError(404, 'not_found');
    await this.write(p.incident.id, async (tx, rec) => {
      const [inv] = await tx
        .update(invitations)
        .set({ revokedAt: this.now() })
        .where(and(eq(invitations.id, invitationId), eq(invitations.incidentId, p.incident.id), isNull(invitations.revokedAt)))
        .returning();
      if (!inv) throw new AppError(404, 'not_found');
      await rec(p.incident.id, { type: 'invitation.revoked', actorMemberId: p.member.id, payload: { invitationId } });
    });
  }

  private async usableInvitation(token: string) {
    const [inv] = await this.db.select().from(invitations).where(eq(invitations.tokenHash, hashToken(token)));
    if (!inv || inv.revokedAt || inv.expiresAt <= this.now()) return null;
    const [incident] = await this.db.select().from(incidents).where(eq(incidents.id, inv.incidentId));
    if (!incident) return null;
    if (inv.kind === 'participant' && incident.status !== 'active') return null;
    return { inv, incident };
  }

  /** Minimal public preview for the join page. Same 404 for every failure: no oracle for guessing. */
  async previewInvitation(token: string) {
    const u = await this.usableInvitation(token);
    if (!u) throw new AppError(404, 'invalid_invitation', 'This link is not valid any more.');
    return {
      kind: u.inv.kind as 'participant' | 'reviewer',
      incident: { id: u.incident.id, title: u.incident.title, type: u.incident.type, status: u.incident.status, createdAt: u.incident.createdAt.toISOString() },
      profiles: u.inv.kind === 'reviewer' ? ['reviewer'] : SELF_SELECTABLE,
    };
  }

  /**
   * Name-only join. Idempotent on (incident, joinKey): a double-submitted or
   * retried join returns the same member. The profile is a label; the role is
   * always participant (or reviewer for reviewer links).
   */
  async join(token: string, input: { displayName: string; profile: string; joinKey: string }): Promise<{ incidentId: string; member: MemberRow; sessionToken: string; created: boolean }> {
    const u = await this.usableInvitation(token);
    if (!u) throw new AppError(404, 'invalid_invitation', 'This link is not valid any more.');
    const reviewer = u.inv.kind === 'reviewer';
    const profile = reviewer ? 'reviewer' : input.profile;
    if (!reviewer && !SELF_SELECTABLE.includes(profile as Profile)) throw new AppError(400, 'invalid_profile');
    const role: Role = reviewer ? 'reviewer' : 'participant';
    const incidentId = u.incident.id;

    const body = async (tx: Tx, rec?: (id: string, e: RecordInput) => Promise<RecordedEvent>) => {
      const inserted = await tx
        .insert(members)
        .values({ incidentId, displayName: input.displayName, profile, role, joinKey: mutant('dup-participant') ? `${input.joinKey}:${Date.now()}` : input.joinKey, invitationId: u.inv.id })
        .onConflictDoNothing({ target: [members.incidentId, members.joinKey] })
        .returning();
      let member = inserted[0];
      const created = !!member;
      if (!member) {
        [member] = await tx.select().from(members).where(and(eq(members.incidentId, incidentId), eq(members.joinKey, input.joinKey)));
        if (member.leftAt) throw new AppError(409, 'left', 'You left this incident. Ask for a new link to rejoin.');
      } else {
        await tx.update(invitations).set({ uses: sql`${invitations.uses} + 1` }).where(eq(invitations.id, u.inv.id));
        if (rec) {
          await rec(incidentId, { type: 'member.joined', actorMemberId: member.id, payload: memberPayload(member) });
          await this.ensureSuggestedGroup(tx, rec, incidentId, member);
        }
      }
      const sessionToken = await this.newSession(tx, incidentId, member);
      return { incidentId, member, sessionToken, created };
    };
    if (u.incident.status === 'closed') return this.db.transaction((tx) => body(tx)); // reviewer after close: no events
    return this.write(incidentId, (tx, rec) => body(tx, rec));
  }

  async leave(p: Principal): Promise<void> {
    if (p.member.role === 'owner') throw new AppError(400, 'owner_cannot_leave', 'The owner closes the incident instead.');
    if (p.incident.status !== 'active') throw new AppError(409, 'incident_closed');
    await this.write(p.incident.id, async (tx, rec) => {
      await tx.update(members).set({ leftAt: this.now(), online: false }).where(eq(members.id, p.member.id));
      await tx
        .update(sessions)
        .set({ revokedAt: this.now(), revokedReason: 'left' })
        .where(and(eq(sessions.memberId, p.member.id), isNull(sessions.revokedAt)));
      await rec(p.incident.id, { type: 'member.left', actorMemberId: p.member.id, payload: { memberId: p.member.id, displayName: p.member.displayName } });
    });
  }

  async setRole(p: Principal, memberId: string, role: 'commander' | 'participant'): Promise<void> {
    this.assertCan(p, 'role.grant');
    const target = await this.memberIn(p.incident.id, memberId);
    if (target.role === 'owner' || target.role === 'reviewer') throw new AppError(400, 'invalid_target');
    if (target.leftAt) throw new AppError(400, 'member_left');
    if (target.role === role) return;
    await this.write(p.incident.id, async (tx, rec) => {
      await tx.update(members).set({ role }).where(eq(members.id, memberId));
      await rec(p.incident.id, { type: 'member.role_changed', actorMemberId: p.member.id, payload: { memberId, displayName: target.displayName, from: target.role, to: role } });
      if (role === 'commander') await this.ensureGroupMembership(tx, rec, p.incident.id, 'Command', 'suggested', 'commander', memberId, p.member.id);
    });
  }

  // ---------------------------------------------------------------- groups

  async createGroup(p: Principal, name: string, memberIds: string[]): Promise<GroupDTO> {
    this.assertCan(p, 'group.manage');
    for (const id of memberIds) await this.memberIn(p.incident.id, id);
    return this.write(p.incident.id, async (tx, rec) => {
      const [g] = await tx
        .insert(groups)
        .values({ incidentId: p.incident.id, name, kind: 'custom', createdBy: p.member.id })
        .onConflictDoNothing({ target: [groups.incidentId, groups.name] })
        .returning();
      if (!g) throw new AppError(409, 'group_exists', 'A group with that name already exists.');
      await rec(p.incident.id, { type: 'group.created', actorMemberId: p.member.id, payload: { groupId: g.id, name, kind: 'custom' } });
      for (const id of new Set(memberIds)) {
        await tx.insert(groupMembers).values({ groupId: g.id, memberId: id, incidentId: p.incident.id, addedBy: p.member.id });
        await rec(p.incident.id, { type: 'group.member_added', actorMemberId: p.member.id, payload: { groupId: g.id, memberId: id } });
      }
      return { id: g.id, name: g.name, kind: 'custom', memberIds: [...new Set(memberIds)] };
    });
  }

  async setGroupMember(p: Principal, groupId: string, memberId: string, add: boolean): Promise<void> {
    this.assertCan(p, 'group.manage');
    if (!isUuid(groupId)) throw new AppError(404, 'not_found');
    const [g] = await this.db.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.incidentId, p.incident.id)));
    if (!g) throw new AppError(404, 'not_found');
    await this.memberIn(p.incident.id, memberId);
    await this.write(p.incident.id, async (tx, rec) => {
      if (add) {
        const ins = await tx
          .insert(groupMembers)
          .values({ groupId, memberId, incidentId: p.incident.id, addedBy: p.member.id })
          .onConflictDoNothing()
          .returning();
        if (ins.length) await rec(p.incident.id, { type: 'group.member_added', actorMemberId: p.member.id, payload: { groupId, memberId } });
      } else {
        const del = await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.memberId, memberId))).returning();
        if (del.length) await rec(p.incident.id, { type: 'group.member_removed', actorMemberId: p.member.id, payload: { groupId, memberId } });
      }
    });
  }

  private async ensureSuggestedGroup(tx: Tx, rec: (id: string, e: RecordInput) => Promise<RecordedEvent>, incidentId: string, member: MemberRow) {
    const name = SUGGESTED_GROUP[member.profile as Profile];
    if (name) await this.ensureGroupMembership(tx, rec, incidentId, name, 'suggested', member.profile, member.id, null);
  }

  private async ensureGroupMembership(
    tx: Tx,
    rec: (id: string, e: RecordInput) => Promise<RecordedEvent>,
    incidentId: string,
    name: string,
    kind: 'suggested' | 'custom',
    profileKey: string | null,
    memberId: string,
    addedBy: string | null
  ) {
    let [g] = await tx.select().from(groups).where(and(eq(groups.incidentId, incidentId), eq(groups.name, name)));
    if (!g) {
      [g] = await tx.insert(groups).values({ incidentId, name, kind, profileKey }).onConflictDoNothing().returning();
      if (!g) [g] = await tx.select().from(groups).where(and(eq(groups.incidentId, incidentId), eq(groups.name, name)));
      else await rec(incidentId, { type: 'group.created', actorMemberId: addedBy, payload: { groupId: g.id, name, kind } });
    }
    const ins = await tx.insert(groupMembers).values({ groupId: g.id, memberId, incidentId, addedBy }).onConflictDoNothing().returning();
    if (ins.length) await rec(incidentId, { type: 'group.member_added', actorMemberId: addedBy, payload: { groupId: g.id, memberId, suggested: kind === 'suggested' } });
  }

  // ---------------------------------------------------------------- sessions

  private async newSession(tx: Tx, incidentId: string, member: MemberRow): Promise<string> {
    const token = newToken();
    await tx.insert(sessions).values({
      tokenHash: hashToken(token),
      memberId: member.id,
      incidentId,
      expiresAt: new Date(this.now().getTime() + SESSION_TTL[member.role as Role]),
    });
    return token;
  }

  /** Resolve a session cookie to a principal. Null for anything invalid, expired, revoked or cross-incident. */
  /** For media authorization: the same checks as resolveSession, by session id. */
  async resolveSessionById(sessionId: string): Promise<Principal | null> {
    if (!isUuid(sessionId)) return null;
    const [row] = await this.db
      .select({ session: sessions, member: members, incident: incidents })
      .from(sessions)
      .innerJoin(members, eq(members.id, sessions.memberId))
      .innerJoin(incidents, eq(incidents.id, sessions.incidentId))
      .where(eq(sessions.id, sessionId));
    if (!row || row.session.revokedAt || row.session.expiresAt <= this.now() || row.member.leftAt) return null;
    return row;
  }

  async resolveSession(incidentId: string, token: string | undefined): Promise<Principal | null> {
    if (!token || !isUuid(incidentId)) return null;
    const [row] = await this.db
      .select({ session: sessions, member: members, incident: incidents })
      .from(sessions)
      .innerJoin(members, eq(members.id, sessions.memberId))
      .innerJoin(incidents, eq(incidents.id, sessions.incidentId))
      .where(eq(sessions.tokenHash, hashToken(token)));
    if (!row) return null;
    if (row.session.incidentId !== incidentId && !mutant('cross-incident')) return null; // FR-1.6: a session is valid for one incident only
    if (row.session.incidentId !== incidentId) {
      const [other] = await this.db.select().from(incidents).where(eq(incidents.id, incidentId));
      if (!other) return null;
      return { ...row, incident: other };
    }
    if (row.session.revokedAt || row.session.expiresAt <= this.now()) return null;
    if (row.member.leftAt) return null;
    return row;
  }

  // ---------------------------------------------------------------- presence

  /** Record a connection change. Skipped silently for closed incidents (record frozen). */
  async setOnline(p: Principal, online: boolean, reason: string): Promise<void> {
    const incident = await this.getIncident(p.incident.id);
    if (!incident || incident.status !== 'active' || p.member.role === 'reviewer') return;
    try {
      await this.write(p.incident.id, async (tx, rec) => {
        // A member who has left stays offline: a late "connected" write from a socket
        // handshake that raced the leave must not resurrect them (found by test).
        const updated = await tx
          .update(members)
          .set({ online, lastSeenAt: this.now() })
          .where(and(eq(members.id, p.member.id), isNull(members.leftAt)))
          .returning({ id: members.id });
        if (!updated.length) return;
        await rec(p.incident.id, {
          type: online ? 'member.connected' : 'member.disconnected',
          actorMemberId: p.member.id,
          payload: { memberId: p.member.id, displayName: p.member.displayName, reason },
        });
      });
    } catch (e) {
      // A close racing a disconnect is expected; anything else is real.
      if (!(e instanceof AppError && e.code === 'incident_closed')) throw e;
    }
  }

  /**
   * Run once at startup, before sockets are accepted. A crashed or restarted
   * process never recorded its sockets closing, so the database may still say
   * people are online. Record those disconnections so the record does not show
   * `connected → connected` across an outage (found in browser testing).
   * The true disconnect time is unknown; the payload says so.
   */
  async reconcilePresenceOnStartup(): Promise<number> {
    const stale = await this.db
      .select({ member: members })
      .from(members)
      .innerJoin(incidents, eq(incidents.id, members.incidentId))
      .where(and(eq(members.online, true), eq(incidents.status, 'active')));
    for (const { member } of stale) {
      await this.write(member.incidentId, async (tx, rec) => {
        await tx.update(members).set({ online: false }).where(eq(members.id, member.id));
        await rec(member.incidentId, {
          type: 'member.disconnected',
          actorMemberId: member.id,
          payload: { memberId: member.id, displayName: member.displayName, reason: 'server_restart', timeApproximate: true, lastSeenAt: member.lastSeenAt?.toISOString() ?? null },
        });
      });
    }
    return stale.length;
  }

  // ---------------------------------------------------------------- reads

  private async memberIn(incidentId: string, memberId: string): Promise<MemberRow> {
    if (!isUuid(memberId)) throw new AppError(404, 'member_not_found');
    const [m] = await this.db.select().from(members).where(and(eq(members.id, memberId), eq(members.incidentId, incidentId)));
    if (!m) throw new AppError(404, 'member_not_found');
    return m;
  }

  async incidentDTO(row: IncidentRow): Promise<IncidentDTO> {
    return {
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status as IncidentDTO['status'],
      location: { latitude: row.locationLat, longitude: row.locationLon, label: row.locationLabel },
      createdAt: row.createdAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      drones: await this.attachedDrones(row.id),
    };
  }

  async snapshot(p: Principal): Promise<IncidentSnapshotDTO> {
    this.assertCan(p, 'history.read');
    const id = p.incident.id;
    // Read everything in one snapshot-isolated transaction so lastSeq matches the state.
    return this.db.transaction(
      async (tx) => {
        const [incident] = await tx.select().from(incidents).where(eq(incidents.id, id));
        const memberRows = await tx.select().from(members).where(eq(members.incidentId, id)).orderBy(members.joinedAt);
        const groupRows = await tx.select().from(groups).where(eq(groups.incidentId, id)).orderBy(groups.createdAt);
        const gm = await tx.select().from(groupMembers).where(eq(groupMembers.incidentId, id));
        const droneRows = await tx
          .select({ d: incidentDrones.deviceId })
          .from(incidentDrones)
          .where(and(eq(incidentDrones.incidentId, id), isNull(incidentDrones.detachedAt)));
        const groupIdsOf = (mid: string) => gm.filter((x) => x.memberId === mid).map((x) => x.groupId);
        const memberDTOs: MemberDTO[] = memberRows.map((m) => memberDTO(m, groupIdsOf(m.id)));
        const snap: IncidentSnapshotDTO = {
          incident: {
            id: incident.id,
            title: incident.title,
            type: incident.type,
            status: incident.status as IncidentDTO['status'],
            location: { latitude: incident.locationLat, longitude: incident.locationLon, label: incident.locationLabel },
            createdAt: incident.createdAt.toISOString(),
            closedAt: incident.closedAt?.toISOString() ?? null,
            drones: droneRows.map((r) => r.d).sort(),
          },
          me: memberDTOs.find((m) => m.id === p.member.id)!,
          members: memberDTOs,
          groups: groupRows.map((g) => ({ id: g.id, name: g.name, kind: g.kind as GroupDTO['kind'], memberIds: gm.filter((x) => x.groupId === g.id).map((x) => x.memberId) })),
          annotations: await loadAnnotations(tx, id),
          locations: await latestLocations(tx, id),
          messages: [],
          observations: [],
          viewRequests: [],
      locationSharing: [],
          lastSeq: incident.lastSeq,
          serverTime: this.now().toISOString(),
        };
        for (const extra of this.snapshotExtras) Object.assign(snap, await extra(tx, p));
        if (p.member.role === 'owner') {
          const inv = await tx.select().from(invitations).where(eq(invitations.incidentId, id)).orderBy(desc(invitations.createdAt));
          snap.invitations = inv.map(invitationDTO);
        }
        return snap;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    );
  }
}

// ---------------------------------------------------------------- mappers

export function memberDTO(m: MemberRow, groupIds: string[] = []): MemberDTO {
  return {
    id: m.id,
    displayName: m.displayName,
    profile: m.profile,
    role: m.role as MemberDTO['role'],
    joinedAt: m.joinedAt.toISOString(),
    leftAt: m.leftAt?.toISOString() ?? null,
    online: m.online,
    lastSeenAt: m.lastSeenAt?.toISOString() ?? null,
    groupIds,
  };
}

function memberPayload(m: MemberRow) {
  return { memberId: m.id, displayName: m.displayName, profile: m.profile, role: m.role };
}

function invitationDTO(i: typeof invitations.$inferSelect): InvitationDTO {
  return {
    id: i.id,
    kind: i.kind as InvitationDTO['kind'],
    label: i.label,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    revokedAt: i.revokedAt?.toISOString() ?? null,
    uses: i.uses,
  };
}

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
