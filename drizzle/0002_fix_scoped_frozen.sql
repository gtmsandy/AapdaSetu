-- Fix for 0001: PL/pgSQL resolves record fields when it plans an expression, so
-- `TG_TABLE_NAME = 'invitations' AND rec.kind = ...` raised "record has no field
-- kind" on tables without that column instead of the intended AS001. Read the
-- columns through jsonb, which yields NULL for absent keys.
-- Found by backend/tests/incident.test.ts ("freezes the record at the database layer").
CREATE OR REPLACE FUNCTION aapda_scoped_frozen() RETURNS trigger AS $$
DECLARE
  row_json jsonb;
  st text;
BEGIN
  IF TG_OP = 'DELETE' THEN row_json := to_jsonb(OLD); ELSE row_json := to_jsonb(NEW); END IF;
  SELECT status INTO st FROM incidents WHERE id = (row_json->>'incident_id')::uuid;
  IF st = 'closed' THEN
    IF TG_TABLE_NAME = 'members' AND row_json->>'role' = 'reviewer' THEN
      IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END IF;
    IF TG_TABLE_NAME = 'invitations' AND row_json->>'kind' = 'reviewer' THEN
      IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION '% on % rejected: incident % is closed', TG_OP, TG_TABLE_NAME, row_json->>'incident_id' USING ERRCODE = 'AS001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$ LANGUAGE plpgsql;
