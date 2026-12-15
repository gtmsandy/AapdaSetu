-- Map items and location history follow the same archive rules as the rest of
-- the record (FR-2.4 history keeps old geometry versions, NFR-8.5 closed is read-only).

-- 1. Versions are append-only: an edit is a new version, never an overwrite.
CREATE TRIGGER annotation_versions_append_only
  BEFORE UPDATE OR DELETE ON annotation_versions
  FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint
CREATE TRIGGER member_locations_append_only
  BEFORE UPDATE OR DELETE ON member_locations
  FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint

-- 2. Nothing changes once the incident is closed.
CREATE TRIGGER annotations_frozen BEFORE INSERT OR UPDATE OR DELETE ON annotations FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER annotation_versions_frozen BEFORE INSERT ON annotation_versions FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER member_locations_frozen BEFORE INSERT ON member_locations FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint

-- 3. Annotation rows may only move forward: version +1 or soft delete. No hard delete.
CREATE OR REPLACE FUNCTION aapda_annotation_forward() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'annotations are never deleted, only marked deleted' USING ERRCODE = 'AS001';
  END IF;
  IF NEW.current_version < OLD.current_version OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
     OR NEW.kind <> OLD.kind OR NEW.incident_id <> OLD.incident_id THEN
    RAISE EXCEPTION 'annotation % can only move forward', OLD.id USING ERRCODE = 'AS001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER annotations_forward BEFORE UPDATE OR DELETE ON annotations FOR EACH ROW EXECUTE FUNCTION aapda_annotation_forward();
