/**
 * Drone view requests (S-6.5.x): "can a drone look at…". A request is a task for
 * the human drone operators. Nothing here sends a command to a drone.
 *
 * State machine (enforced here; the database refuses any change to a finished
 * request and any update that skips a version):
 *
 *   open ──assign──▶ assigned ──accept──▶ accepted ──start──▶ in_progress ──complete──▶ completed
 *     │                 │  ▲                 │                    │
 *     └──accept─────────┼──┘ (self)          │                    │
 *     any of open/assigned/accepted/in_progress ──cancel──▶ cancelled
 *     assigned/accepted ──decline──▶ open
 */
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { ViewRequestDTO, ViewRequestStatus, ViewRequestTarget } from '@cockpit/protocol';
import type { Db, Tx } from '../db/client.js';
import { groups, members, viewRequests } from '../db/schema.js';
import { AppError, IncidentService, type Principal } from './service.js';

export const requestSchema = z.object({
  clientId: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('location'), latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180), label: z.string().trim().max(80).nullish() }),
    z.object({ kind: z.literal('participant'), memberId: z.string().uuid() }),
    z.object({ kind: z.literal('group'), groupId: z.string().uuid() }),
  ]),
  preferredDroneId: z.string().max(64).nullish(),
  note: z.string().trim().max(500).default(''),
  priority: z.enum(['normal', 'urgent', 'emergency']).default('normal'),
});

export const ACTIONS = ['assign', 'accept', 'start', 'complete', 'cancel', 'decline'] as const;
export type RequestAction = (typeof ACTIONS)[number];
export const transitionSchema = z.object({
  baseVersion: z.number().int().positive(),
  assigneeId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
});

type Row = typeof viewRequests.$inferSelect;

function dto(r: Row): ViewRequestDTO {
  return {
    id: r.id,
    clientId: r.clientId,
    requesterId: r.requesterMemberId,
    target: { kind: r.targetKind, ...(r.target as object) } as ViewRequestTarget,
    preferredDroneId: r.preferredDroneId,
    note: r.note,
    priority: r.priority as ViewRequestDTO['priority'],
    status: r.status as ViewRequestStatus,
    assigneeId: r.assigneeMemberId,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const isLead = (p: Principal) => p.member.role === 'owner' || p.member.role === 'commander';
/** Who may take requests: drone operators, plus commanders and the owner. */
const isOperator = (p: Principal) => p.member.profile === 'drone_operator' || isLead(p);

const FROM: Record<RequestAction, ViewRequestStatus[]> = {
  assign: ['open', 'assigned', 'accepted'],
  accept: ['open', 'assigned'],
  start: ['accepted'],
  complete: ['accepted', 'in_progress'],
  cancel: ['open', 'assigned', 'accepted', 'in_progress'],
  decline: ['assigned', 'accepted'],
};

export class RequestService {
  constructor(private db: Db, private incidents: IncidentService) {}

  async create(p: Principal, input: z.infer<typeof requestSchema>): Promise<{ request: ViewRequestDTO; created: boolean }> {
    this.incidents.assertCan(p, 'live.write');
    const [prev] = await this.db.select().from(viewRequests).where(and(eq(viewRequests.incidentId, p.incident.id), eq(viewRequests.requesterMemberId, p.member.id), eq(viewRequests.clientId, input.clientId)));
    if (prev) return { request: dto(prev), created: false };
    const t = input.target;
    if (t.kind === 'participant') {
      const [m] = await this.db.select().from(members).where(and(eq(members.id, t.memberId), eq(members.incidentId, p.incident.id)));
      if (!m || m.leftAt || m.role === 'reviewer') throw new AppError(400, 'unknown_member');
    }
    if (t.kind === 'group') {
      const [g] = await this.db.select().from(groups).where(and(eq(groups.id, t.groupId), eq(groups.incidentId, p.incident.id)));
      if (!g) throw new AppError(400, 'unknown_group');
    }
    if (input.preferredDroneId && !(await this.incidents.attachedDrones(p.incident.id)).includes(input.preferredDroneId)) throw new AppError(400, 'drone_not_in_incident');
    const { kind, ...target } = t;
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [r] = await tx
        .insert(viewRequests)
        .values({ incidentId: p.incident.id, requesterMemberId: p.member.id, clientId: input.clientId, targetKind: kind, target, preferredDroneId: input.preferredDroneId ?? null, note: input.note, priority: input.priority })
        .returning();
      const out = dto(r);
      await rec(p.incident.id, { type: 'request.created', actorMemberId: p.member.id, payload: { request: out } });
      return { request: out, created: true };
    });
  }

  async transition(p: Principal, id: string, action: RequestAction, input: z.infer<typeof transitionSchema>): Promise<ViewRequestDTO> {
    this.incidents.assertCan(p, 'live.write');
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [r] = await tx.select().from(viewRequests).where(and(eq(viewRequests.id, id), eq(viewRequests.incidentId, p.incident.id))).for('update');
      if (!r) throw new AppError(404, 'not_found');
      if (r.version !== input.baseVersion) throw new AppError(409, 'version_conflict', `This request changed (now ${r.status.replace('_', ' ')}). Reload and try again.`);
      if (!FROM[action].includes(r.status as ViewRequestStatus)) throw new AppError(409, 'invalid_transition', `Cannot ${action} a request that is ${r.status.replace('_', ' ')}.`);

      const mine = r.assigneeMemberId === p.member.id;
      let status: ViewRequestStatus;
      let assignee = r.assigneeMemberId;
      switch (action) {
        case 'assign': {
          if (!isLead(p)) throw new AppError(403, 'forbidden', 'Only commanders and the owner assign requests.');
          if (!input.assigneeId) throw new AppError(400, 'assignee_required');
          const [m] = await tx.select().from(members).where(and(eq(members.id, input.assigneeId), eq(members.incidentId, p.incident.id)));
          if (!m || m.leftAt || m.role === 'reviewer') throw new AppError(400, 'unknown_member');
          status = 'assigned';
          assignee = m.id;
          break;
        }
        case 'accept':
          if (!isOperator(p)) throw new AppError(403, 'forbidden', 'Only drone operators (or commanders) take requests.');
          if (r.status === 'assigned' && !mine) throw new AppError(403, 'forbidden', 'This request is assigned to someone else.');
          status = 'accepted';
          assignee = p.member.id;
          break;
        case 'start':
          if (!mine) throw new AppError(403, 'forbidden', 'Only the person who accepted it can start it.');
          status = 'in_progress';
          break;
        case 'complete':
          if (!mine && !isLead(p)) throw new AppError(403, 'forbidden');
          status = 'completed';
          break;
        case 'cancel':
          if (r.requesterMemberId !== p.member.id && !isLead(p)) throw new AppError(403, 'forbidden', 'Only the requester or a commander can cancel.');
          status = 'cancelled';
          break;
        case 'decline':
          if (!mine) throw new AppError(403, 'forbidden');
          status = 'open';
          assignee = null;
          break;
      }
      const [next] = await tx
        .update(viewRequests)
        .set({ status, assigneeMemberId: assignee, version: r.version + 1, updatedAt: new Date() })
        .where(eq(viewRequests.id, id))
        .returning();
      const out = dto(next);
      await rec(p.incident.id, { type: `request.${action}`, actorMemberId: p.member.id, payload: { request: out, from: r.status, note: input.note ?? null } });
      return out;
    });
  }

  async list(tx: Tx | Db, incidentId: string): Promise<ViewRequestDTO[]> {
    return (await tx.select().from(viewRequests).where(eq(viewRequests.incidentId, incidentId)).orderBy(asc(viewRequests.createdAt))).map(dto);
  }
}
