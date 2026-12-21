CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text DEFAULT 'fan' NOT NULL,
	"token_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_email_lower" CHECK ("users"."email" = lower("users"."email")),
	CONSTRAINT "users_email_len" CHECK (char_length("users"."email") BETWEEN 3 AND 254),
	CONSTRAINT "users_name_len" CHECK (char_length("users"."name") BETWEEN 1 AND 40),
	CONSTRAINT "users_role" CHECK ("users"."role" IN ('fan','admin')),
	CONSTRAINT "users_token_version" CHECK ("users"."token_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"short_name" text NOT NULL,
	"batting_order" smallint NOT NULL,
	"role" text NOT NULL,
	"bat_skill" smallint NOT NULL,
	"bowl_skill" smallint NOT NULL,
	"bowl_type" text,
	CONSTRAINT "players_team_order_uq" UNIQUE("team_id","batting_order"),
	CONSTRAINT "players_batting_order" CHECK ("players"."batting_order" BETWEEN 1 AND 11),
	CONSTRAINT "players_role" CHECK ("players"."role" IN ('bat','bowl','ar','wk')),
	CONSTRAINT "players_bat_skill" CHECK ("players"."bat_skill" BETWEEN 1 AND 100),
	CONSTRAINT "players_bowl_skill" CHECK ("players"."bowl_skill" BETWEEN 0 AND 100),
	CONSTRAINT "players_bowl_type" CHECK (("players"."bowl_type" IS NULL AND "players"."bowl_skill" = 0) OR ("players"."bowl_type" IS NOT NULL AND "players"."bowl_type" IN ('pace','spin') AND "players"."bowl_skill" > 0))
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"short_code" char(3) NOT NULL,
	"color" text NOT NULL,
	CONSTRAINT "teams_name_unique" UNIQUE("name"),
	CONSTRAINT "teams_short_code_unique" UNIQUE("short_code"),
	CONSTRAINT "teams_color_hex" CHECK ("teams"."color" ~ '^#[0-9a-fA-F]{6}$'),
	CONSTRAINT "teams_short_code_upper" CHECK ("teams"."short_code" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "balls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "balls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stream_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"match_id" uuid NOT NULL,
	"innings_id" uuid NOT NULL,
	"innings_no" smallint NOT NULL,
	"over_index" smallint NOT NULL,
	"ball_in_over" smallint NOT NULL,
	"delivery_in_over" smallint NOT NULL,
	"batter_id" uuid NOT NULL,
	"non_striker_id" uuid NOT NULL,
	"bowler_id" uuid NOT NULL,
	"runs_bat" smallint NOT NULL,
	"extra_type" text NOT NULL,
	"extra_runs" smallint NOT NULL,
	"total_runs" smallint NOT NULL,
	"is_legal" boolean NOT NULL,
	"is_free_hit" boolean NOT NULL,
	"is_wicket" boolean NOT NULL,
	"wicket_kind" text,
	"dismissed_id" uuid,
	"fielder_id" uuid,
	"bowler_credited" boolean NOT NULL,
	"team_runs_after" integer NOT NULL,
	"team_wickets_after" smallint NOT NULL,
	"team_legal_balls_after" smallint NOT NULL,
	"batter_runs_after" integer NOT NULL,
	"batter_balls_after" integer NOT NULL,
	"bowler_runs_after" integer NOT NULL,
	"bowler_wickets_after" smallint NOT NULL,
	"bowler_legal_balls_after" smallint NOT NULL,
	"target" integer,
	"outcome_code" text NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "balls_stream_seq_uq" UNIQUE("stream_id","seq"),
	CONSTRAINT "balls_seq" CHECK ("balls"."seq" > 0),
	CONSTRAINT "balls_innings_no" CHECK ("balls"."innings_no" IN (1, 2)),
	CONSTRAINT "balls_over_index" CHECK ("balls"."over_index" BETWEEN 0 AND 19),
	CONSTRAINT "balls_ball_in_over" CHECK ("balls"."ball_in_over" BETWEEN 1 AND 6),
	CONSTRAINT "balls_delivery_in_over" CHECK ("balls"."delivery_in_over" >= "balls"."ball_in_over"),
	CONSTRAINT "balls_batters_differ" CHECK ("balls"."batter_id" <> "balls"."non_striker_id"),
	CONSTRAINT "balls_runs_bat" CHECK ("balls"."runs_bat" BETWEEN 0 AND 6),
	CONSTRAINT "balls_extra_runs" CHECK ("balls"."extra_runs" BETWEEN 0 AND 7),
	CONSTRAINT "balls_total" CHECK ("balls"."total_runs" = "balls"."runs_bat" + "balls"."extra_runs"),
	CONSTRAINT "balls_extra_shape" CHECK (("balls"."extra_type" = 'none' AND "balls"."extra_runs" = 0)
        OR ("balls"."extra_type" = 'wide' AND "balls"."runs_bat" = 0 AND "balls"."extra_runs" >= 1)
        OR ("balls"."extra_type" = 'no_ball' AND "balls"."extra_runs" >= 1)
        OR ("balls"."extra_type" IN ('bye','leg_bye') AND "balls"."runs_bat" = 0 AND "balls"."extra_runs" >= 1)),
	CONSTRAINT "balls_legal" CHECK ("balls"."is_legal" = ("balls"."extra_type" NOT IN ('wide','no_ball'))),
	CONSTRAINT "balls_wicket_shape" CHECK ("balls"."is_wicket" = ("balls"."wicket_kind" IS NOT NULL) AND "balls"."is_wicket" = ("balls"."dismissed_id" IS NOT NULL)),
	CONSTRAINT "balls_bowler_credit" CHECK ("balls"."bowler_credited" = COALESCE("balls"."wicket_kind" IN ('bowled','caught','lbw','stumped'), false)),
	CONSTRAINT "balls_free_hit_dismissal" CHECK (NOT "balls"."is_free_hit" OR "balls"."wicket_kind" IS NULL OR "balls"."wicket_kind" = 'run_out'),
	CONSTRAINT "balls_no_ball_dismissal" CHECK ("balls"."extra_type" <> 'no_ball' OR "balls"."wicket_kind" IS NULL OR "balls"."wicket_kind" = 'run_out'),
	CONSTRAINT "balls_wide_dismissal" CHECK ("balls"."extra_type" <> 'wide' OR "balls"."wicket_kind" IS NULL OR "balls"."wicket_kind" IN ('run_out','stumped')),
	CONSTRAINT "balls_snapshot" CHECK ("balls"."team_runs_after" >= 0 AND "balls"."team_wickets_after" BETWEEN 0 AND 10
        AND "balls"."team_legal_balls_after" BETWEEN 0 AND 120 AND "balls"."batter_runs_after" >= 0
        AND "balls"."batter_balls_after" >= 0 AND "balls"."bowler_runs_after" >= 0
        AND "balls"."bowler_wickets_after" BETWEEN 0 AND 10 AND "balls"."bowler_legal_balls_after" BETWEEN 0 AND 24),
	CONSTRAINT "balls_target" CHECK (("balls"."innings_no" = 1 AND "balls"."target" IS NULL) OR ("balls"."innings_no" = 2 AND "balls"."target" IS NOT NULL AND "balls"."target" >= 1))
);
--> statement-breakpoint
CREATE TABLE "batting_stats" (
	"innings_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"batting_position" smallint NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"balls" integer DEFAULT 0 NOT NULL,
	"fours" integer DEFAULT 0 NOT NULL,
	"sixes" integer DEFAULT 0 NOT NULL,
	"dots" integer DEFAULT 0 NOT NULL,
	"is_out" boolean DEFAULT false NOT NULL,
	"dismissal_kind" text,
	"dismissed_by_bowler_id" uuid,
	"out_at_seq" bigint,
	CONSTRAINT "batting_stats_pk" PRIMARY KEY("innings_id","player_id"),
	CONSTRAINT "batting_stats_position_uq" UNIQUE("innings_id","batting_position"),
	CONSTRAINT "batting_stats_position" CHECK ("batting_stats"."batting_position" BETWEEN 1 AND 11),
	CONSTRAINT "batting_stats_counts" CHECK ("batting_stats"."runs" >= 0 AND "batting_stats"."balls" >= 0 AND "batting_stats"."fours" >= 0 AND "batting_stats"."sixes" >= 0 AND "batting_stats"."dots" >= 0),
	CONSTRAINT "batting_stats_out" CHECK ("batting_stats"."is_out" = ("batting_stats"."dismissal_kind" IS NOT NULL) AND "batting_stats"."is_out" = ("batting_stats"."out_at_seq" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "bowling_stats" (
	"innings_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"legal_balls" integer DEFAULT 0 NOT NULL,
	"runs_conceded" integer DEFAULT 0 NOT NULL,
	"wickets" integer DEFAULT 0 NOT NULL,
	"wides" integer DEFAULT 0 NOT NULL,
	"no_balls" integer DEFAULT 0 NOT NULL,
	"dots" integer DEFAULT 0 NOT NULL,
	"maidens" integer DEFAULT 0 NOT NULL,
	"fours" integer DEFAULT 0 NOT NULL,
	"sixes" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bowling_stats_pk" PRIMARY KEY("innings_id","player_id"),
	CONSTRAINT "bowling_stats_legal_balls" CHECK ("bowling_stats"."legal_balls" BETWEEN 0 AND 24),
	CONSTRAINT "bowling_stats_wickets" CHECK ("bowling_stats"."wickets" BETWEEN 0 AND 10),
	CONSTRAINT "bowling_stats_counts" CHECK ("bowling_stats"."runs_conceded" >= 0 AND "bowling_stats"."wides" >= 0 AND "bowling_stats"."no_balls" >= 0 AND "bowling_stats"."dots" >= 0
        AND "bowling_stats"."maidens" >= 0 AND "bowling_stats"."fours" >= 0 AND "bowling_stats"."sixes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "innings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"innings_no" smallint NOT NULL,
	"batting_team_id" uuid NOT NULL,
	"bowling_team_id" uuid NOT NULL,
	"status" text DEFAULT 'live' NOT NULL,
	"end_reason" text,
	"target" integer,
	"runs" integer DEFAULT 0 NOT NULL,
	"wickets" smallint DEFAULT 0 NOT NULL,
	"legal_balls" smallint DEFAULT 0 NOT NULL,
	"delivery_index" integer DEFAULT 0 NOT NULL,
	"striker_id" uuid,
	"non_striker_id" uuid,
	"current_bowler_id" uuid,
	"previous_over_bowler_id" uuid,
	"next_batting_order" smallint DEFAULT 3 NOT NULL,
	"free_hit_pending" boolean DEFAULT false NOT NULL,
	"partnership_runs" integer DEFAULT 0 NOT NULL,
	"partnership_balls" integer DEFAULT 0 NOT NULL,
	"wides" integer DEFAULT 0 NOT NULL,
	"no_balls" integer DEFAULT 0 NOT NULL,
	"byes" integer DEFAULT 0 NOT NULL,
	"leg_byes" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "innings_match_no_uq" UNIQUE("match_id","innings_no"),
	CONSTRAINT "innings_id_match_uq" UNIQUE("id","match_id"),
	CONSTRAINT "innings_no" CHECK ("innings"."innings_no" IN (1, 2)),
	CONSTRAINT "innings_teams_differ" CHECK ("innings"."batting_team_id" <> "innings"."bowling_team_id"),
	CONSTRAINT "innings_status" CHECK ("innings"."status" IN ('live','completed')),
	CONSTRAINT "innings_end_reason" CHECK (("innings"."status" = 'completed') = ("innings"."end_reason" IS NOT NULL AND "innings"."completed_at" IS NOT NULL)),
	CONSTRAINT "innings_target" CHECK (("innings"."innings_no" = 1 AND "innings"."target" IS NULL) OR ("innings"."innings_no" = 2 AND "innings"."target" IS NOT NULL AND "innings"."target" >= 1)),
	CONSTRAINT "innings_runs" CHECK ("innings"."runs" >= 0),
	CONSTRAINT "innings_wickets" CHECK ("innings"."wickets" BETWEEN 0 AND 10),
	CONSTRAINT "innings_legal_balls" CHECK ("innings"."legal_balls" BETWEEN 0 AND 120),
	CONSTRAINT "innings_delivery_index" CHECK ("innings"."delivery_index" >= "innings"."legal_balls"),
	CONSTRAINT "innings_next_batting_order" CHECK ("innings"."next_batting_order" BETWEEN 1 AND 12),
	CONSTRAINT "innings_batters_differ" CHECK ("innings"."striker_id" IS NULL OR "innings"."non_striker_id" IS NULL OR "innings"."striker_id" <> "innings"."non_striker_id"),
	CONSTRAINT "innings_extras" CHECK ("innings"."wides" >= 0 AND "innings"."no_balls" >= 0 AND "innings"."byes" >= 0 AND "innings"."leg_byes" >= 0),
	CONSTRAINT "innings_partnership" CHECK ("innings"."partnership_runs" >= 0 AND "innings"."partnership_balls" >= 0)
);
--> statement-breakpoint
CREATE TABLE "match_streams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"current_match_id" uuid,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"simulator_epoch" bigint DEFAULT 0 NOT NULL,
	"next_cycle_no" integer DEFAULT 1 NOT NULL,
	"stream_instance_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "match_streams_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "match_streams_public_id" CHECK ("match_streams"."public_id" ~ '^[a-z0-9-]{1,32}$'),
	CONSTRAINT "match_streams_last_seq" CHECK ("match_streams"."last_seq" >= 0),
	CONSTRAINT "match_streams_epoch" CHECK ("match_streams"."simulator_epoch" >= 0),
	CONSTRAINT "match_streams_next_cycle" CHECK ("match_streams"."next_cycle_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"stream_id" uuid NOT NULL,
	"cycle_no" integer NOT NULL,
	"team_a_id" uuid NOT NULL,
	"team_b_id" uuid NOT NULL,
	"batting_first_id" uuid NOT NULL,
	"toss_winner_id" uuid NOT NULL,
	"seed" bigint NOT NULL,
	"status" text DEFAULT 'live' NOT NULL,
	"winner_team_id" uuid,
	"result_text" text,
	"win_margin_runs" smallint,
	"win_margin_wickets" smallint,
	"first_seq" bigint,
	"last_seq" bigint,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "matches_stream_cycle_uq" UNIQUE("stream_id","cycle_no"),
	CONSTRAINT "matches_id_stream_uq" UNIQUE("id","stream_id"),
	CONSTRAINT "matches_cycle_no" CHECK ("matches"."cycle_no" >= 1),
	CONSTRAINT "matches_teams_differ" CHECK ("matches"."team_a_id" <> "matches"."team_b_id"),
	CONSTRAINT "matches_batting_first" CHECK ("matches"."batting_first_id" IN ("matches"."team_a_id", "matches"."team_b_id")),
	CONSTRAINT "matches_toss_winner" CHECK ("matches"."toss_winner_id" IN ("matches"."team_a_id", "matches"."team_b_id")),
	CONSTRAINT "matches_winner" CHECK ("matches"."winner_team_id" IS NULL OR "matches"."winner_team_id" IN ("matches"."team_a_id", "matches"."team_b_id")),
	CONSTRAINT "matches_status" CHECK ("matches"."status" IN ('live','completed')),
	CONSTRAINT "matches_completed_fields" CHECK (("matches"."status" = 'completed') = ("matches"."completed_at" IS NOT NULL AND "matches"."result_text" IS NOT NULL)),
	CONSTRAINT "matches_single_margin" CHECK ("matches"."win_margin_runs" IS NULL OR "matches"."win_margin_wickets" IS NULL),
	CONSTRAINT "matches_seq_range" CHECK ("matches"."first_seq" IS NULL OR "matches"."last_seq" IS NULL OR "matches"."first_seq" <= "matches"."last_seq")
);
--> statement-breakpoint
CREATE TABLE "overs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"innings_no" smallint NOT NULL,
	"over_index" smallint NOT NULL,
	"innings_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"runs" smallint DEFAULT 0 NOT NULL,
	"legal_balls" smallint DEFAULT 0 NOT NULL,
	"opened_at_seq" bigint,
	"locked_at_seq" bigint,
	"settled_at_seq" bigint,
	"actual_bucket" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overs_match_innings_over_uq" UNIQUE("match_id","innings_no","over_index"),
	CONSTRAINT "overs_id_match_uq" UNIQUE("id","match_id"),
	CONSTRAINT "overs_innings_no" CHECK ("overs"."innings_no" IN (1, 2)),
	CONSTRAINT "overs_over_index" CHECK ("overs"."over_index" BETWEEN 0 AND 19),
	CONSTRAINT "overs_status" CHECK ("overs"."status" IN ('open','locked','settled','void')),
	CONSTRAINT "overs_runs" CHECK ("overs"."runs" >= 0),
	CONSTRAINT "overs_legal_balls" CHECK ("overs"."legal_balls" BETWEEN 0 AND 6),
	CONSTRAINT "overs_locked_seq" CHECK (("overs"."status" IN ('locked','settled')) = ("overs"."locked_at_seq" IS NOT NULL)),
	CONSTRAINT "overs_settled_fields" CHECK (("overs"."status" = 'settled') = ("overs"."settled_at_seq" IS NOT NULL AND "overs"."actual_bucket" IS NOT NULL)),
	CONSTRAINT "overs_actual_bucket" CHECK ("overs"."actual_bucket" IS NULL OR "overs"."actual_bucket" IN ('0-5','6-10','11+'))
);
--> statement-breakpoint
CREATE TABLE "leaderboard_entries" (
	"match_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"exact_count" integer DEFAULT 0 NOT NULL,
	"adjacent_count" integer DEFAULT 0 NOT NULL,
	"settled_count" integer DEFAULT 0 NOT NULL,
	"last_scored_seq" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leaderboard_entries_pk" PRIMARY KEY("match_id","user_id"),
	CONSTRAINT "leaderboard_counts" CHECK ("leaderboard_entries"."points" >= 0 AND "leaderboard_entries"."exact_count" >= 0 AND "leaderboard_entries"."adjacent_count" >= 0
        AND "leaderboard_entries"."settled_count" >= "leaderboard_entries"."exact_count" + "leaderboard_entries"."adjacent_count"),
	CONSTRAINT "leaderboard_points_consistent" CHECK ("leaderboard_entries"."points" = 10 * "leaderboard_entries"."exact_count" + 3 * "leaderboard_entries"."adjacent_count")
);
--> statement-breakpoint
CREATE TABLE "prediction_results" (
	"prediction_id" uuid PRIMARY KEY NOT NULL,
	"actual_runs" smallint,
	"actual_bucket" text,
	"points" smallint NOT NULL,
	"outcome" text NOT NULL,
	"settled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_results_points" CHECK ("prediction_results"."points" IN (0, 3, 10)),
	CONSTRAINT "prediction_results_outcome_points" CHECK (("prediction_results"."outcome" = 'exact' AND "prediction_results"."points" = 10) OR ("prediction_results"."outcome" = 'adjacent' AND "prediction_results"."points" = 3)
        OR ("prediction_results"."outcome" IN ('miss','void') AND "prediction_results"."points" = 0)),
	CONSTRAINT "prediction_results_void_shape" CHECK (("prediction_results"."outcome" = 'void') = ("prediction_results"."actual_runs" IS NULL AND "prediction_results"."actual_bucket" IS NULL)),
	CONSTRAINT "prediction_results_runs" CHECK ("prediction_results"."actual_runs" IS NULL OR "prediction_results"."actual_runs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"over_id" uuid NOT NULL,
	"innings_no" smallint NOT NULL,
	"over_index" smallint NOT NULL,
	"bucket" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "predictions_user_over_uq" UNIQUE("user_id","over_id"),
	CONSTRAINT "predictions_bucket" CHECK ("predictions"."bucket" IN ('0-5','6-10','11+')),
	CONSTRAINT "predictions_innings_no" CHECK ("predictions"."innings_no" IN (1, 2)),
	CONSTRAINT "predictions_over_index" CHECK ("predictions"."over_index" BETWEEN 0 AND 19)
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chat_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stream_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"chat_seq" bigint,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_stream_seq_uq" UNIQUE("stream_id","chat_seq"),
	CONSTRAINT "chat_messages_user_idem_uq" UNIQUE("user_id","idempotency_key"),
	CONSTRAINT "chat_messages_text_len" CHECK (char_length("chat_messages"."text") BETWEEN 1 AND 280),
	CONSTRAINT "chat_messages_status" CHECK ("chat_messages"."status" IN ('published','blocked')),
	CONSTRAINT "chat_messages_seq_when_published" CHECK (("chat_messages"."status" = 'published') = ("chat_messages"."chat_seq" IS NOT NULL)),
	CONSTRAINT "chat_messages_seq_positive" CHECK ("chat_messages"."chat_seq" IS NULL OR "chat_messages"."chat_seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "chat_streams" (
	"stream_id" uuid PRIMARY KEY NOT NULL,
	"last_chat_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "chat_streams_last_seq" CHECK ("chat_streams"."last_chat_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "moderation_results" (
	"message_id" bigint PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text NOT NULL,
	"model" text,
	"confidence" real,
	"latency_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_decision" CHECK ("moderation_results"."decision" IN ('allow','block')),
	CONSTRAINT "moderation_source" CHECK ("moderation_results"."source" IN ('lexicon','llm','fallback')),
	CONSTRAINT "moderation_confidence" CHECK ("moderation_results"."confidence" IS NULL OR ("moderation_results"."confidence" >= 0 AND "moderation_results"."confidence" <= 1)),
	CONSTRAINT "moderation_latency" CHECK ("moderation_results"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rate_limit_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "rate_limit_events_key_len" CHECK (char_length("rate_limit_events"."key") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE TABLE "ai_commentary" (
	"ball_id" bigint PRIMARY KEY NOT NULL,
	"stream_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"text" text NOT NULL,
	"template_id" text NOT NULL,
	"source" text NOT NULL,
	"facts" jsonb NOT NULL,
	"model" text,
	"attempts" smallint DEFAULT 1 NOT NULL,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_commentary_stream_seq_uq" UNIQUE("stream_id","seq"),
	CONSTRAINT "ai_commentary_text_len" CHECK (char_length("ai_commentary"."text") BETWEEN 1 AND 200),
	CONSTRAINT "ai_commentary_source" CHECK ("ai_commentary"."source" IN ('ai','fallback')),
	CONSTRAINT "ai_commentary_model" CHECK ("ai_commentary"."source" = 'fallback' OR "ai_commentary"."model" IS NOT NULL),
	CONSTRAINT "ai_commentary_attempts" CHECK ("ai_commentary"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "innings_summaries" (
	"innings_id" uuid PRIMARY KEY NOT NULL,
	"highlights" jsonb NOT NULL,
	"source" text NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "innings_summaries_three" CHECK (jsonb_typeof("innings_summaries"."highlights") = 'array' AND jsonb_array_length("innings_summaries"."highlights") = 3),
	CONSTRAINT "innings_summaries_source" CHECK ("innings_summaries"."source" IN ('ai','fallback'))
);
--> statement-breakpoint
CREATE TABLE "admin_audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "admin_audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"target" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_audit_action" CHECK (char_length("admin_audit_log"."action") BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE TABLE "ball_publications" (
	"stream_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"instance_id" text NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	"published_local_at" timestamp with time zone NOT NULL,
	"published_redis_at" timestamp with time zone,
	CONSTRAINT "ball_publications_pk" PRIMARY KEY("stream_id","seq"),
	CONSTRAINT "ball_publications_seq" CHECK ("ball_publications"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "outbox_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"leased_by" text,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_events_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "outbox_status" CHECK ("outbox_events"."status" IN ('pending','leased','done','dead')),
	CONSTRAINT "outbox_attempts" CHECK ("outbox_events"."attempts" >= 0),
	CONSTRAINT "outbox_lease_shape" CHECK (("outbox_events"."status" = 'leased') = ("outbox_events"."lease_token" IS NOT NULL AND "outbox_events"."lease_until" IS NOT NULL AND "outbox_events"."leased_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint"),
	CONSTRAINT "push_endpoint_https" CHECK ("push_subscriptions"."endpoint" LIKE 'https://%'),
	CONSTRAINT "push_endpoint_len" CHECK (char_length("push_subscriptions"."endpoint") <= 1024),
	CONSTRAINT "push_failure_count" CHECK ("push_subscriptions"."failure_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_batter_id_players_id_fk" FOREIGN KEY ("batter_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_non_striker_id_players_id_fk" FOREIGN KEY ("non_striker_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_bowler_id_players_id_fk" FOREIGN KEY ("bowler_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_dismissed_id_players_id_fk" FOREIGN KEY ("dismissed_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_fielder_id_players_id_fk" FOREIGN KEY ("fielder_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_innings_match_fk" FOREIGN KEY ("innings_id","match_id") REFERENCES "public"."innings"("id","match_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_stream_fk" FOREIGN KEY ("match_id","stream_id") REFERENCES "public"."matches"("id","stream_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batting_stats" ADD CONSTRAINT "batting_stats_innings_id_innings_id_fk" FOREIGN KEY ("innings_id") REFERENCES "public"."innings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batting_stats" ADD CONSTRAINT "batting_stats_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batting_stats" ADD CONSTRAINT "batting_stats_dismissed_by_bowler_id_players_id_fk" FOREIGN KEY ("dismissed_by_bowler_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bowling_stats" ADD CONSTRAINT "bowling_stats_innings_id_innings_id_fk" FOREIGN KEY ("innings_id") REFERENCES "public"."innings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bowling_stats" ADD CONSTRAINT "bowling_stats_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_batting_team_id_teams_id_fk" FOREIGN KEY ("batting_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_bowling_team_id_teams_id_fk" FOREIGN KEY ("bowling_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_striker_id_players_id_fk" FOREIGN KEY ("striker_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_non_striker_id_players_id_fk" FOREIGN KEY ("non_striker_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_current_bowler_id_players_id_fk" FOREIGN KEY ("current_bowler_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings" ADD CONSTRAINT "innings_previous_over_bowler_id_players_id_fk" FOREIGN KEY ("previous_over_bowler_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_stream_id_match_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."match_streams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_team_a_id_teams_id_fk" FOREIGN KEY ("team_a_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_team_b_id_teams_id_fk" FOREIGN KEY ("team_b_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_batting_first_id_teams_id_fk" FOREIGN KEY ("batting_first_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_toss_winner_id_teams_id_fk" FOREIGN KEY ("toss_winner_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_winner_team_id_teams_id_fk" FOREIGN KEY ("winner_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overs" ADD CONSTRAINT "overs_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overs" ADD CONSTRAINT "overs_innings_match_fk" FOREIGN KEY ("innings_id","match_id") REFERENCES "public"."innings"("id","match_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "leaderboard_entries_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "leaderboard_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_results" ADD CONSTRAINT "prediction_results_prediction_id_predictions_id_fk" FOREIGN KEY ("prediction_id") REFERENCES "public"."predictions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_over_match_fk" FOREIGN KEY ("over_id","match_id") REFERENCES "public"."overs"("id","match_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_stream_fk" FOREIGN KEY ("match_id","stream_id") REFERENCES "public"."matches"("id","stream_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_streams" ADD CONSTRAINT "chat_streams_stream_id_match_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."match_streams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_results" ADD CONSTRAINT "moderation_results_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_commentary" ADD CONSTRAINT "ai_commentary_ball_id_balls_id_fk" FOREIGN KEY ("ball_id") REFERENCES "public"."balls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings_summaries" ADD CONSTRAINT "innings_summaries_innings_id_innings_id_fk" FOREIGN KEY ("innings_id") REFERENCES "public"."innings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_log" ADD CONSTRAINT "admin_audit_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ball_publications" ADD CONSTRAINT "ball_publications_stream_id_match_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."match_streams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "balls_innings_over_idx" ON "balls" USING btree ("innings_id","over_index");--> statement-breakpoint
CREATE INDEX "balls_match_seq_idx" ON "balls" USING btree ("match_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_one_live_per_stream" ON "matches" USING btree ("stream_id") WHERE "matches"."status" = 'live';--> statement-breakpoint
CREATE UNIQUE INDEX "overs_one_open_per_match" ON "overs" USING btree ("match_id") WHERE "overs"."status" = 'open';--> statement-breakpoint
CREATE INDEX "leaderboard_rank_idx" ON "leaderboard_entries" USING btree ("match_id","points" DESC NULLS LAST,"exact_count" DESC NULLS LAST,"last_scored_seq");--> statement-breakpoint
CREATE INDEX "predictions_over_idx" ON "predictions" USING btree ("over_id");--> statement-breakpoint
CREATE INDEX "rate_limit_events_key_at_idx" ON "rate_limit_events" USING btree ("key","at");--> statement-breakpoint
CREATE INDEX "admin_audit_log_created_idx" ON "admin_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "outbox_claimable_idx" ON "outbox_events" USING btree ("available_at") WHERE "outbox_events"."status" IN ('pending','leased');