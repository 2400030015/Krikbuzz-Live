-- Hand-written (plan §6.2). Not expressible in the Drizzle schema.

-- 1. Circular FK, step two: match_streams.current_match_id -> matches, DEFERRABLE so the
--    stream row and its new current match can be written in either order inside one
--    transaction (cycle rollover). The composite target also guarantees that the current
--    match belongs to this very stream.
ALTER TABLE "match_streams"
  ADD CONSTRAINT "match_streams_current_match_fk"
  FOREIGN KEY ("current_match_id", "id") REFERENCES "matches" ("id", "stream_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- 2. balls is append-only: reject UPDATE and DELETE.
CREATE FUNCTION "balls_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'balls is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "balls_immutable"
  BEFORE UPDATE OR DELETE ON "balls"
  FOR EACH ROW EXECUTE FUNCTION "balls_reject_mutation"();
--> statement-breakpoint
CREATE TRIGGER "balls_no_truncate"
  BEFORE TRUNCATE ON "balls"
  FOR EACH STATEMENT EXECUTE FUNCTION "balls_reject_mutation"();
