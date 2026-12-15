CREATE TABLE "drone_samples" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"incident_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"attribute" text NOT NULL,
	"payload" jsonb NOT NULL,
	"source_time" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "drone_samples" ADD CONSTRAINT "drone_samples_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drone_samples_replay" ON "drone_samples" USING btree ("incident_id","received_at");--> statement-breakpoint
-- Drone history is append-only and frozen with its incident (same rules as member_locations).
CREATE TRIGGER drone_samples_append_only BEFORE UPDATE OR DELETE ON drone_samples FOR EACH ROW EXECUTE FUNCTION aapda_events_append_only();
--> statement-breakpoint
CREATE TRIGGER drone_samples_frozen BEFORE INSERT ON drone_samples FOR EACH ROW EXECUTE FUNCTION aapda_scoped_frozen();
