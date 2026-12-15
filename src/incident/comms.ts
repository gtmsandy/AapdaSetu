/**
 * Communications (FR-4.2) and field sharing (FR-4.1, FR-4.4).
 *
 * Privacy rule used everywhere (HTTP, socket fan-out, history, media): an item
 * addressed to groups or people is visible to its frozen recipient list and its
 * sender only (plus reviewers, who audit the closed record). Recipient lists are
 * resolved at send time; joining a group later does not reveal old traffic.
 *
 * Delivery truth: the server never marks a message delivered when it stores it.
 * "delivered" comes only from the recipient's device (socket receipt), and
 * "acknowledged" only from the recipient pressing Acknowledge.
 */
import { mutant } from '../mutations.js';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, arrayContains, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AttachmentDTO, ItemContext, MessageDTO, ObservationDTO, ReceiptDTO, VoiceNoteDTO } from '@cockpit/protocol';
import { isArchiveViolation, isUniqueViolation, type Db, type Tx } from '../db/client.js';
import { annotations, attachments, groupMembers, groups, members, messageReceipts, messages, observations } from '../db/schema.js';
import { can, type Role } from './profiles.js';
import { AppError, IncidentService, type Principal } from './service.js';

// ------------------------------------------------------------------ input schemas

const lat = z.number().finite().min(-90).max(90);
const lon = z.number().finite().min(-180).max(180);
const clientId = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const contextSchema = z
  .object({
    location: z.object({ latitude: lat, longitude: lon, label: z.string().trim().max(80).nullish() }).optional(),
    droneId: z.string().max(64).optional(),
    annotationId: z.string().uuid().optional(),
    observationId: z.string().uuid().optional(),
  })
  .strict()
  .default({});

export const sendSchema = z.object({
  clientId,
  kind: z.enum(['message', 'order', 'alert']),
  priority: z.enum(['normal', 'urgent', 'emergency']).optional(),
  audience: z.object({
    type: z.enum(['all', 'groups', 'members']),
    groupIds: z.array(z.string().uuid()).max(50).optional(),
    memberIds: z.array(z.string().uuid()).max(200).optional(),
  }),
  body: z.string().trim().max(2000),
  requiresAck: z.boolean().optional(),
  context: contextSchema,
  voice: z.object({ attachmentId: z.string().uuid(), durationMs: z.number().int().min(200).max(5 * 60_000) }).optional(),
}).refine((x) => x.body.length > 0 || !!x.voice, { message: 'Write a message or record a voice note.', path: ['body'] });

export const observationSchema = z.object({
  clientId,
  body: z.string().trim().max(2000).default(''),
  location: z.object({ latitude: lat, longitude: lon, accuracyM: z.number().finite().nonnegative().max(100_000).nullish(), source: z.enum(['gps', 'simulated', 'map']) }).nullish(),
  observedAt: z.string().datetime(),
  droneId: z.string().max(64).nullish(),
  annotationId: z.string().uuid().nullish(),
  attachmentIds: z.array(z.string().uuid()).max(4).default([]),
  audience: z.object({ type: z.enum(['all', 'groups']), groupIds: z.array(z.string().uuid()).max(50).default([]) }).default({ type: 'all', groupIds: [] }),
});

// ------------------------------------------------------------------ media rules

export const MEDIA_LIMITS: Record<string, { maxBytes: number; sniff: (b: Buffer) => boolean }> = {
  'image/jpeg': { maxBytes: 10 * 1024 * 1024, sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { maxBytes: 10 * 1024 * 1024, sniff: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { maxBytes: 10 * 1024 * 1024, sniff: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  'video/mp4': { maxBytes: 30 * 1024 * 1024, sniff: (b) => b.toString('latin1', 4, 8) === 'ftyp' },
  'video/quicktime': { maxBytes: 30 * 1024 * 1024, sniff: (b) => b.toString('latin1', 4, 8) === 'ftyp' || b.toString('latin1', 4, 8) === 'moov' || b.toString('latin1', 4, 8) === 'wide' },
  'video/webm': { maxBytes: 30 * 1024 * 1024, sniff: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  // Voice notes: WebM/Opus (Chrome, Firefox), MP4/AAC (Safari), Ogg/Opus.
  'audio/webm': { maxBytes: 5 * 1024 * 1024, sniff: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  'audio/mp4': { maxBytes: 5 * 1024 * 1024, sniff: (b) => b.toString('latin1', 4, 8) === 'ftyp' },
  'audio/ogg': { maxBytes: 5 * 1024 * 1024, sniff: (b) => b.toString('latin1', 0, 4) === 'OggS' },
};
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

// ------------------------------------------------------------------ helpers

type MsgRow = typeof messages.$inferSelect;
type ObsRow = typeof observations.$inferSelect;
type RcptRow = typeof messageReceipts.$inferSelect;

const isLead = (p: Principal) => p.member.role === 'owner' || p.member.role === 'commander';

export function messageVisible(m: Pick<MsgRow, 'audienceType' | 'recipientIds' | 'senderMemberId'>, p: Principal): boolean {
  if (p.member.role === 'reviewer' || mutant('group-leak')) return true;
  if (m.audienceType === 'all') return true;
  return m.senderMemberId === p.member.id || m.recipientIds.includes(p.member.id);
}

export function observationVisible(o: Pick<ObsRow, 'recipientIds' | 'authorMemberId'>, p: Principal): boolean {
  if (p.member.role === 'reviewer' || !o.recipientIds) return true;
  return o.authorMemberId === p.member.id || o.recipientIds.includes(p.member.id);
}

function receiptDTO(r: RcptRow): ReceiptDTO {
  return { memberId: r.memberId, deliveredAt: r.deliveredAt?.toISOString() ?? null, acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null };
}

function messageDTO(m: MsgRow, receipts: RcptRow[], viewer: Principal): MessageDTO {
  const seesAll = viewer.member.id === m.senderMemberId || viewer.member.role === 'reviewer';
  return {
    id: m.id,
    clientId: m.clientId,
    senderId: m.senderMemberId,
    kind: m.kind as MessageDTO['kind'],
    priority: m.priority as MessageDTO['priority'],
    audience: { type: m.audienceType as MessageDTO['audience']['type'], groupIds: m.groupIds, memberIds: m.memberIds },
    // A recipient of a private message learns who else got it (like an email's To: line); that is intended.
    recipientIds: m.recipientIds,
    body: m.body,
    requiresAck: m.requiresAck,
    context: m.context as ItemContext,
    voice: m.voice ? { ...(m.voice as Omit<VoiceNoteDTO, 'url'>), url: attachmentUrl(m.incidentId, (m.voice as { attachmentId: string }).attachmentId) } : null,
    createdAt: m.createdAt.toISOString(),
    receipts: receipts.filter((r) => r.messageId === m.id && (seesAll || r.memberId === viewer.member.id)).map(receiptDTO),
  };
}

const attachmentUrl = (incidentId: string, id: string) => `/api/incidents/${incidentId}/attachments/${id}`;

function observationDTO(o: ObsRow, atts: (typeof attachments.$inferSelect)[]): ObservationDTO {
  return {
    id: o.id,
    clientId: o.clientId,
    authorId: o.authorMemberId,
    body: o.body,
    location:
      o.latitude !== null && o.longitude !== null
        ? { latitude: o.latitude, longitude: o.longitude, accuracyM: o.accuracyM, source: (o.locationSource ?? 'map') as 'gps' | 'simulated' | 'map' }
        : null,
    observedAt: o.observedAt.toISOString(),
    createdAt: o.createdAt.toISOString(),
    droneId: o.droneId,
    annotationId: o.annotationId,
    attachments: o.attachmentIds
      .map((id) => atts.find((a) => a.id === id))
      .filter((a): a is NonNullable<typeof a> => !!a)
      .map((a): AttachmentDTO => ({ id: a.id, contentType: a.contentType, sizeBytes: a.sizeBytes, url: attachmentUrl(o.incidentId, a.id) })),
    audience: { type: o.audienceType as 'all' | 'groups', groupIds: o.groupIds },
  };
}

/** SQL filter for "items this member may see" (messages). */
const msgVisibleSql = (p: Principal) =>
  p.member.role === 'reviewer' || mutant('group-leak')
    ? sql`true`
    : or(eq(messages.audienceType, 'all'), eq(messages.senderMemberId, p.member.id), arrayContains(messages.recipientIds, [p.member.id]));
const obsVisibleSql = (p: Principal) =>
  p.member.role === 'reviewer' ? sql`true` : or(isNull(observations.recipientIds), eq(observations.authorMemberId, p.member.id), arrayContains(observations.recipientIds, [p.member.id]));

// ------------------------------------------------------------------ service

export class CommsService {
  constructor(
    private db: Db,
    private incidents: IncidentService,
    private opts: { attachmentsDir: string }
  ) {}

  /** Members a message or observation goes to, resolved now. Excludes the sender. */
  private async resolveRecipients(p: Principal, type: 'all' | 'groups' | 'members', groupIds: string[], memberIds: string[]): Promise<string[]> {
    const inc = p.incident.id;
    const active = and(eq(members.incidentId, inc), isNull(members.leftAt), sql`${members.role} <> 'reviewer'`);
    let ids: string[];
    if (type === 'all') {
      ids = (await this.db.select({ id: members.id }).from(members).where(active)).map((r) => r.id);
    } else if (type === 'groups') {
      if (!groupIds.length) throw new AppError(400, 'no_recipients', 'Choose at least one group.');
      const found = await this.db.select({ id: groups.id }).from(groups).where(and(eq(groups.incidentId, inc), inArray(groups.id, groupIds)));
      if (found.length !== new Set(groupIds).size) throw new AppError(400, 'unknown_group');
      // A participant talks inside their own groups; commanders and the owner can address any group.
      if (!isLead(p)) {
        const mine = (await this.db.select({ g: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.memberId, p.member.id))).map((r) => r.g);
        if (groupIds.some((g) => !mine.includes(g))) throw new AppError(403, 'not_in_group', 'You can only send to groups you are in.');
      }
      ids = (
        await this.db
          .selectDistinct({ id: members.id })
          .from(groupMembers)
          .innerJoin(members, eq(members.id, groupMembers.memberId))
          .where(and(inArray(groupMembers.groupId, groupIds), active))
      ).map((r) => r.id);
    } else {
      if (!memberIds.length) throw new AppError(400, 'no_recipients', 'Choose at least one person.');
      const found = (await this.db.select({ id: members.id }).from(members).where(and(active, inArray(members.id, memberIds)))).map((r) => r.id);
      if (found.length !== new Set(memberIds).size) throw new AppError(400, 'unknown_member', 'Someone you chose is not (or no longer) in this incident.');
      ids = found;
    }
    return [...new Set(ids)].filter((id) => id !== p.member.id);
  }

  private async checkContext(p: Principal, c: ItemContext): Promise<void> {
    if (c.droneId && !(await this.incidents.attachedDrones(p.incident.id)).includes(c.droneId)) throw new AppError(400, 'drone_not_in_incident');
    if (c.annotationId) {
      const [a] = await this.db.select({ id: annotations.id }).from(annotations).where(and(eq(annotations.id, c.annotationId), eq(annotations.incidentId, p.incident.id)));
      if (!a) throw new AppError(400, 'unknown_annotation');
    }
    if (c.observationId) {
      const [o] = await this.db.select().from(observations).where(and(eq(observations.id, c.observationId), eq(observations.incidentId, p.incident.id)));
      if (!o || !observationVisible(o, p)) throw new AppError(400, 'unknown_observation');
    }
  }

  // ---------------------------------------------------------------- messages

  async send(p: Principal, input: z.infer<typeof sendSchema>): Promise<{ message: MessageDTO; created: boolean }> {
    this.incidents.assertCan(p, 'live.write');
    if (input.kind === 'order' && !can(p.member.role as Role, 'comms.order') && !mutant('priv-escalation')) throw new AppError(403, 'forbidden', 'Only commanders and the owner can give orders.');
    const existing = await this.byClientId(p, input.clientId);
    if (existing) return { message: existing, created: false };

    const recipients = await this.resolveRecipients(p, input.audience.type, input.audience.groupIds ?? [], input.audience.memberIds ?? []);
    // "Everyone" also means people who join later: a broadcast sent before anyone else is in is kept
    // for them (they get a receipt when their device first receives it). Groups and people must exist now.
    if (!recipients.length && input.audience.type !== 'all') throw new AppError(400, 'no_recipients', 'Nobody else is in that audience right now.');
    await this.checkContext(p, input.context);
    let voice: Omit<VoiceNoteDTO, 'url'> | null = null;
    if (input.voice) {
      const [a] = await this.db.select().from(attachments).where(and(eq(attachments.id, input.voice.attachmentId), eq(attachments.incidentId, p.incident.id)));
      if (!a || a.uploaderMemberId !== p.member.id || !a.contentType.startsWith('audio/')) throw new AppError(400, 'unknown_attachment', 'That voice note was not found.');
      const [used] = await this.db.select({ id: messages.id }).from(messages).where(and(eq(messages.incidentId, p.incident.id), sql`${messages.voice}->>'attachmentId' = ${a.id}`));
      if (used) throw new AppError(409, 'attachment_in_use');
      voice = { attachmentId: a.id, durationMs: input.voice.durationMs, contentType: a.contentType, sizeBytes: a.sizeBytes };
    }
    // Orders and alerts always ask for acknowledgement; alerts are always emergency priority.
    const requiresAck = input.kind !== 'message' || !!input.requiresAck;
    const priority = input.kind === 'alert' ? 'emergency' : (input.priority ?? (input.kind === 'order' ? 'urgent' : 'normal'));

    try {
      return await this.incidents.write(p.incident.id, async (tx, rec) => {
        const [m] = await tx
          .insert(messages)
          .values({
            incidentId: p.incident.id,
            senderMemberId: p.member.id,
            clientId: input.clientId,
            kind: input.kind,
            priority,
            audienceType: input.audience.type,
            groupIds: input.audience.groupIds ?? [],
            memberIds: input.audience.memberIds ?? [],
            recipientIds: recipients,
            body: input.body,
            requiresAck,
            context: input.context,
            voice,
          })
          .returning();
        const rows = recipients.length
          ? await tx
              .insert(messageReceipts)
              .values(recipients.map((memberId) => ({ messageId: m.id, incidentId: p.incident.id, memberId, ...(mutant('premature-delivered') ? { deliveredAt: new Date() } : {}) })))
              .returning()
          : [];
        const dto = messageDTO(m, rows, p);
        // Broadcasts are part of the shared record (late joiners see standing orders); private traffic is not.
        await rec(p.incident.id, {
          type: 'message.sent',
          actorMemberId: p.member.id,
          audience: m.audienceType === 'all' ? null : [p.member.id, ...recipients],
          payload: { message: { ...dto, receipts: [] } },
        });
        return { message: dto, created: true };
      });
    } catch (e) {
      // Two copies of the same send raced: the loser returns the winner's message.
      if (isUniqueViolation(e)) {
        const again = await this.byClientId(p, input.clientId);
        if (again) return { message: again, created: false };
      }
      throw e;
    }
  }

  private async byClientId(p: Principal, cid: string): Promise<MessageDTO | null> {
    const [m] = await this.db.select().from(messages).where(and(eq(messages.incidentId, p.incident.id), eq(messages.senderMemberId, p.member.id), eq(messages.clientId, cid)));
    if (!m) return null;
    const r = await this.db.select().from(messageReceipts).where(eq(messageReceipts.messageId, m.id));
    return messageDTO(m, r, p);
  }

  /**
   * The recipient's device confirms it holds these messages. Idempotent: only the
   * first confirmation per (message, member) is recorded. Unknown or invisible ids are ignored.
   */
  async markDelivered(p: Principal, messageIds: string[]): Promise<number> {
    this.incidents.assertCan(p, 'live.read');
    const ids = [...new Set(messageIds)].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 500);
    if (!ids.length) return 0;
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const rows = await tx
        .select({ m: messages, r: messageReceipts })
        .from(messages)
        .leftJoin(messageReceipts, and(eq(messageReceipts.messageId, messages.id), eq(messageReceipts.memberId, p.member.id)))
        .where(and(eq(messages.incidentId, p.incident.id), inArray(messages.id, ids)));
      let n = 0;
      for (const { m, r } of rows) {
        if (m.senderMemberId === p.member.id || !messageVisible(m, p)) continue;
        if (r?.deliveredAt) continue;
        const at = await this.upsertReceipt(tx, m, p.member.id, { delivered: true });
        await rec(p.incident.id, { type: 'message.delivered', actorMemberId: p.member.id, audience: [m.senderMemberId, p.member.id], payload: { messageId: m.id, memberId: p.member.id, at } });
        n++;
      }
      return n;
    });
  }

  /** Explicit acknowledgement. Implies delivery. */
  async acknowledge(p: Principal, messageId: string): Promise<ReceiptDTO> {
    this.incidents.assertCan(p, 'live.write');
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [m] = await tx.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.incidentId, p.incident.id)));
      if (!m || !messageVisible(m, p)) throw new AppError(404, 'not_found');
      if (m.senderMemberId === p.member.id) throw new AppError(400, 'own_message', 'You cannot acknowledge your own message.');
      const [cur] = await tx.select().from(messageReceipts).where(and(eq(messageReceipts.messageId, m.id), eq(messageReceipts.memberId, p.member.id)));
      if (cur?.acknowledgedAt) return receiptDTO(cur);
      const wasDelivered = !!cur?.deliveredAt;
      const at = await this.upsertReceipt(tx, m, p.member.id, { delivered: true, acknowledged: true });
      const audience = [m.senderMemberId, p.member.id];
      if (!wasDelivered) await rec(p.incident.id, { type: 'message.delivered', actorMemberId: p.member.id, audience, payload: { messageId: m.id, memberId: p.member.id, at } });
      if (!mutant('audit-ack-missing')) await rec(p.incident.id, { type: 'message.acknowledged', actorMemberId: p.member.id, audience, payload: { messageId: m.id, memberId: p.member.id, at, kind: m.kind } });
      const [after] = await tx.select().from(messageReceipts).where(and(eq(messageReceipts.messageId, m.id), eq(messageReceipts.memberId, p.member.id)));
      return receiptDTO(after);
    });
  }

  /** Recipients frozen at send get a receipt row; a late joiner reading a broadcast gets one on first receipt. */
  private async upsertReceipt(tx: Tx, m: MsgRow, memberId: string, what: { delivered?: boolean; acknowledged?: boolean }): Promise<string> {
    const now = new Date();
    await tx.insert(messageReceipts).values({ messageId: m.id, incidentId: m.incidentId, memberId }).onConflictDoNothing();
    const set: Partial<RcptRow> = {};
    if (what.delivered) set.deliveredAt = sql`coalesce(${messageReceipts.deliveredAt}, ${now.toISOString()}::timestamptz)` as unknown as Date;
    if (what.acknowledged) set.acknowledgedAt = sql`coalesce(${messageReceipts.acknowledgedAt}, ${now.toISOString()}::timestamptz)` as unknown as Date;
    await tx.update(messageReceipts).set(set).where(and(eq(messageReceipts.messageId, m.id), eq(messageReceipts.memberId, memberId)));
    return now.toISOString();
  }

  async listMessages(tx: Tx | Db, p: Principal, opts: { before?: Date; limit?: number } = {}): Promise<MessageDTO[]> {
    const limit = Math.min(opts.limit ?? 300, 500);
    const rows = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.incidentId, p.incident.id), msgVisibleSql(p), opts.before ? lt(messages.createdAt, opts.before) : undefined))
      .orderBy(desc(messages.createdAt))
      .limit(limit);
    if (!rows.length) return [];
    const rcpts = await tx.select().from(messageReceipts).where(inArray(messageReceipts.messageId, rows.map((r) => r.id)));
    return rows.reverse().map((m) => messageDTO(m, rcpts, p));
  }

  // ---------------------------------------------------------------- media + observations

  async upload(p: Principal, contentType: string, body: Buffer): Promise<AttachmentDTO> {
    this.incidents.assertCan(p, 'live.write');
    const type = contentType.split(';')[0].trim().toLowerCase();
    const rule = MEDIA_LIMITS[type];
    if (!rule) throw new AppError(415, 'unsupported_media', 'Photos (JPEG, PNG, WebP), short videos (MP4, MOV, WebM) and voice notes only.');
    if (!body.length) throw new AppError(400, 'empty_file');
    if (body.length > rule.maxBytes) throw new AppError(413, 'too_large', `Too large: the limit is ${Math.round(rule.maxBytes / 1024 / 1024)} MB.`);
    // The declared type must match the file's own bytes: no HTML or scripts served as "images".
    if (!rule.sniff(body)) throw new AppError(415, 'content_mismatch', 'The file content does not match its type.');
    const sha256 = createHash('sha256').update(body).digest('hex');
    try {
      return await this.incidents.write(p.incident.id, async (tx) => {
        const [a] = await tx.insert(attachments).values({ incidentId: p.incident.id, uploaderMemberId: p.member.id, contentType: type, sizeBytes: body.length, sha256 }).returning();
        const dir = join(this.opts.attachmentsDir, p.incident.id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        // Written inside the transaction: if the write fails the row is rolled back.
        await writeFile(join(dir, a.id), body, { mode: 0o600, flag: 'wx' });
        return { id: a.id, contentType: type, sizeBytes: body.length, url: attachmentUrl(p.incident.id, a.id) };
      });
    } catch (e) {
      if (isArchiveViolation(e)) throw new AppError(409, 'incident_closed');
      throw e;
    }
  }

  /** File for an attachment, if this member may see it. */
  async readAttachment(p: Principal, id: string): Promise<{ stream: NodeJS.ReadableStream; contentType: string; size: number; sha256: string }> {
    this.incidents.assertCan(p, 'history.read');
    const [a] = await this.db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.incidentId, p.incident.id)));
    if (!a) throw new AppError(404, 'not_found');
    const [o] = await this.db
      .select()
      .from(observations)
      .where(and(eq(observations.incidentId, p.incident.id), arrayContains(observations.attachmentIds, [id])));
    const [m] = o ? [] : await this.db.select().from(messages).where(and(eq(messages.incidentId, p.incident.id), sql`${messages.voice}->>'attachmentId' = ${id}`));
    // Not yet shared: only the uploader. Shared: whoever may see the observation or voice message.
    const allowed = o ? observationVisible(o, p) : m ? messageVisible(m, p) : a.uploaderMemberId === p.member.id || p.member.role === 'reviewer';
    if (!allowed) throw new AppError(404, 'not_found');
    const path = join(this.opts.attachmentsDir, p.incident.id, a.id);
    const st = await stat(path).catch(() => null);
    if (!st) throw new AppError(410, 'file_missing', 'The file for this attachment is missing from storage.');
    return { stream: createReadStream(path), contentType: a.contentType, size: st.size, sha256: a.sha256 };
  }

  async createObservation(p: Principal, input: z.infer<typeof observationSchema>): Promise<{ observation: ObservationDTO; created: boolean }> {
    this.incidents.assertCan(p, 'live.write');
    const [prev] = await this.db.select().from(observations).where(and(eq(observations.incidentId, p.incident.id), eq(observations.authorMemberId, p.member.id), eq(observations.clientId, input.clientId)));
    if (prev) return { observation: observationDTO(prev, await this.attachmentsOf(prev)), created: false };
    if (!input.body && !input.attachmentIds.length) throw new AppError(400, 'empty_observation', 'Add a note, a photo or a video.');
    await this.checkContext(p, { droneId: input.droneId ?? undefined, annotationId: input.annotationId ?? undefined });
    const atts = input.attachmentIds.length ? await this.db.select().from(attachments).where(and(eq(attachments.incidentId, p.incident.id), inArray(attachments.id, input.attachmentIds))) : [];
    if (atts.length !== new Set(input.attachmentIds).size || atts.some((a) => a.uploaderMemberId !== p.member.id)) throw new AppError(400, 'unknown_attachment');
    const used = input.attachmentIds.length
      ? await this.db.select({ id: observations.id }).from(observations).where(and(eq(observations.incidentId, p.incident.id), sql`${observations.attachmentIds} && ${sql.param(input.attachmentIds)}::uuid[]`))
      : [];
    if (used.length) throw new AppError(409, 'attachment_in_use');
    const recipients = input.audience.type === 'groups' ? await this.resolveRecipients(p, 'groups', input.audience.groupIds, []) : null;
    if (recipients && !recipients.length) throw new AppError(400, 'no_recipients', 'Nobody else is in those groups right now.');

    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [o] = await tx
        .insert(observations)
        .values({
          incidentId: p.incident.id,
          authorMemberId: p.member.id,
          clientId: input.clientId,
          body: input.body,
          latitude: input.location?.latitude ?? null,
          longitude: input.location?.longitude ?? null,
          accuracyM: input.location?.accuracyM ?? null,
          locationSource: input.location?.source ?? null,
          observedAt: new Date(input.observedAt),
          droneId: input.droneId ?? null,
          annotationId: input.annotationId ?? null,
          attachmentIds: input.attachmentIds,
          audienceType: input.audience.type,
          groupIds: input.audience.type === 'groups' ? input.audience.groupIds : [],
          recipientIds: recipients ? [p.member.id, ...recipients] : null,
        })
        .returning();
      const dto = observationDTO(o, atts);
      await rec(p.incident.id, { type: 'observation.created', actorMemberId: p.member.id, occurredAt: o.observedAt, audience: o.recipientIds ?? null, payload: { observation: dto } });
      return { observation: dto, created: true };
    });
  }

  private async attachmentsOf(o: ObsRow) {
    return o.attachmentIds.length ? this.db.select().from(attachments).where(inArray(attachments.id, o.attachmentIds)) : [];
  }

  async listObservations(tx: Tx | Db, p: Principal, limit = 300): Promise<ObservationDTO[]> {
    const rows = await tx
      .select()
      .from(observations)
      .where(and(eq(observations.incidentId, p.incident.id), obsVisibleSql(p)))
      .orderBy(desc(observations.createdAt))
      .limit(limit);
    const ids = rows.flatMap((r) => r.attachmentIds);
    const atts = ids.length ? await tx.select().from(attachments).where(inArray(attachments.id, ids)) : [];
    return rows.reverse().map((o) => observationDTO(o, atts));
  }
}
