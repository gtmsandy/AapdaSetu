-- FR-5.3 / NFR-8.5: the closed record cannot be edited, enforced below the API.
-- Errors use SQLSTATE 'AS001' (archive) so the API can map them to HTTP 409.

-- 1. The event log is append-only, always.
CREATE OR REPLACE FUNCTION aapda_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'incident_events is append-only (% rejected)', TG_OP USING ERRCODE = 'AS001';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER incident_events_append_only
  BEFORE UPDATE OR DELETE ON incident_events
  FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint

-- 2. No new events once the incident is closed. The closing transaction inserts
--    its 'incident.closed' event before flipping the status, so it passes.
CREATE OR REPLACE FUNCTION aapda_events_open_incident() RETURNS trigger AS $$
BEGIN
  IF (SELECT status FROM incidents WHERE id = NEW.incident_id) = 'closed' THEN
    RAISE EXCEPTION 'incident % is closed; its record is read-only', NEW.incident_id USING ERRCODE = 'AS001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER incident_events_open_incident
  BEFORE INSERT ON incident_events
  FOR EACH ROW EXECUTE FUNCTION aapda_events_open_incident();
--> statement-breakpoint

-- 3. A closed incident row is frozen, and incidents are never deleted.
CREATE OR REPLACE FUNCTION aapda_incident_frozen() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'incidents cannot be deleted' USING ERRCODE = 'AS001';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'incident % is closed; its record is read-only', OLD.id USING ERRCODE = 'AS001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER incidents_frozen
  BEFORE UPDATE OR DELETE ON incidents
  FOR EACH ROW EXECUTE FUNCTION aapda_incident_frozen();
--> statement-breakpoint

-- 4. Incident-scoped state tables are frozen after close. Single exception:
--    reviewer access (reviewer invitations and reviewer members) may still be
--    created after close, because review happens after the incident ends.
--    Sessions are deliberately not guarded: closing must be able to revoke them.
CREATE OR REPLACE FUNCTION aapda_scoped_frozen() RETURNS trigger AS $$
DECLARE
  rec record;
  st text;
BEGIN
  IF TG_OP = 'DELETE' THEN rec := OLD; ELSE rec := NEW; END IF;
  SELECT status INTO st FROM incidents WHERE id = rec.incident_id;
  IF st = 'closed' THEN
    IF TG_TABLE_NAME = 'members' AND rec.role = 'reviewer' THEN RETURN rec; END IF;
    IF TG_TABLE_NAME = 'invitations' AND rec.kind = 'reviewer' THEN RETURN rec; END IF;
    RAISE EXCEPTION '% on % rejected: incident % is closed', TG_OP, TG_TABLE_NAME, rec.incident_id USING ERRCODE = 'AS001';
  END IF;
  RETURN rec;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER members_frozen BEFORE INSERT OR UPDATE OR DELETE ON members FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER invitations_frozen BEFORE INSERT OR UPDATE OR DELETE ON invitations FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER incident_drones_frozen BEFORE INSERT OR UPDATE OR DELETE ON incident_drones FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER groups_frozen BEFORE INSERT OR UPDATE OR DELETE ON groups FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER group_members_frozen BEFORE INSERT OR UPDATE OR DELETE ON group_members FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
