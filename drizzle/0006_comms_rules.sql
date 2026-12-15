-- Communications follow the archive rules (NFR-8.5) and keep delivery truthful (FR-4.2).

-- 1. Messages, observations and attachments are append-only.
CREATE TRIGGER messages_append_only BEFORE UPDATE OR DELETE ON messages FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint
CREATE TRIGGER observations_append_only BEFORE UPDATE OR DELETE ON observations FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint
CREATE TRIGGER attachments_append_only BEFORE UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint

-- 2. Receipts only move forward: a time, once set, never changes or disappears.
CREATE OR REPLACE FUNCTION aapda_receipt_forward() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'message receipts are never deleted' USING ERRCODE = 'AS001';
  END IF;
  IF (OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS DISTINCT FROM OLD.delivered_at)
     OR (OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at)
     OR NEW.message_id <> OLD.message_id OR NEW.member_id <> OLD.member_id THEN
    RAISE EXCEPTION 'receipt for message % can only move forward', OLD.message_id USING ERRCODE = 'AS001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER message_receipts_forward BEFORE UPDATE OR DELETE ON message_receipts FOR EACH ROW EXECUTE FUNCTION aapda_receipt_forward();
--> statement-breakpoint

-- 3. Requests are never deleted; finished ones (completed/cancelled) never change again.
CREATE OR REPLACE FUNCTION aapda_request_rules() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'view requests are never deleted' USING ERRCODE = 'AS001';
  END IF;
  IF OLD.status IN ('completed', 'cancelled') OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'view request % cannot change this way', OLD.id USING ERRCODE = 'AS001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER view_requests_rules BEFORE UPDATE OR DELETE ON view_requests FOR EACH ROW EXECUTE FUNCTION aapda_request_rules();
--> statement-breakpoint

-- 4. Closed incidents: nothing new, nothing changes.
CREATE TRIGGER messages_frozen BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER message_receipts_frozen BEFORE INSERT OR UPDATE ON message_receipts FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER observations_frozen BEFORE INSERT ON observations FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER attachments_frozen BEFORE INSERT ON attachments FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
--> statement-breakpoint
CREATE TRIGGER view_requests_frozen BEFORE INSERT OR UPDATE ON view_requests FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
