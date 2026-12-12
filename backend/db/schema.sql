-- This module's own tables. No migrations, ever - this file is the single
-- source of truth for this module's schema, edited directly (same rule as
-- mff-core's own App_backend/install/schema.sql). Every table MUST be
-- prefixed with module.manifest.json's tablePrefix ("ai_"). Never DROP and
-- never change an existing column; only add tables or columns
-- (see docs/MFF-Core_module-database-provisioning.md, "Schema diffing").
--
-- Imported by mff-core into this module's own dedicated database
-- (mff_module_ai) at Install/Update. That database has no setup_users table,
-- so user ids here are plain numbers with no foreign key.

-- Settings changed on the Setup page (limits, quotas, who may switch models,
-- ...). One JSON value per key; defaults live in code.
CREATE TABLE IF NOT EXISTS ai_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  value_json MEDIUMTEXT NOT NULL,
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per answer, for the Usage tab. Never any question or answer text
-- (those exist only in each user's own server storage).
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  keyword VARCHAR(32) NULL,
  status VARCHAR(16) NOT NULL,
  prompt_tokens INT NULL,
  completion_tokens INT NULL,
  duration_ms INT NULL,
  first_token_ms INT NULL,
  queue_ms INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_usage_created (created_at),
  KEY idx_ai_usage_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every change of the loaded model: who, from what, to what, how it ended.
CREATE TABLE IF NOT EXISTS ai_model_switch_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  from_keyword VARCHAR(32) NULL,
  to_keyword VARCHAR(32) NOT NULL,
  user_id BIGINT NULL,
  source VARCHAR(16) NOT NULL,
  status VARCHAR(16) NOT NULL,
  message VARCHAR(255) NULL,
  seconds INT NULL,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL DEFAULT NULL,
  KEY idx_ai_switch_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- People who have used the chat, for the hourly cleanup and the total storage
-- figure. No names, no content.
CREATE TABLE IF NOT EXISTS ai_storage_users (
  user_id BIGINT NOT NULL PRIMARY KEY,
  used_bytes BIGINT NULL,
  checked_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who installed, removed, enabled or disabled which AI tool.
CREATE TABLE IF NOT EXISTS ai_tool_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  tool VARCHAR(40) NOT NULL,
  action VARCHAR(20) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Benchmark: the questions, the runs, what was measured per model, and the
-- answers (benchmark questions only, never anyone's chat).
CREATE TABLE IF NOT EXISTS ai_benchmark_prompts (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(100) NOT NULL,
  kind VARCHAR(10) NOT NULL,
  prompt MEDIUMTEXT NOT NULL,
  check_regex VARCHAR(500) NULL,
  enabled TINYINT NOT NULL DEFAULT 1,
  deleted TINYINT NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_benchmark_runs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  models VARCHAR(255) NOT NULL,
  think TINYINT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL,
  message VARCHAR(255) NULL,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_benchmark_models (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  keyword VARCHAR(32) NOT NULL,
  label VARCHAR(100) NOT NULL,
  load_seconds INT NULL,
  gpu_memory_mib INT NULL,
  kv_cache_tokens INT NULL,
  max_concurrency DOUBLE NULL,
  max_model_len INT NULL,
  KEY idx_ai_bench_models_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_benchmark_results (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  keyword VARCHAR(32) NOT NULL,
  prompt_id BIGINT NULL,
  title VARCHAR(100) NOT NULL,
  kind VARCHAR(10) NOT NULL,
  prompt MEDIUMTEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  answer MEDIUMTEXT NULL,
  reasoning_chars INT NULL,
  first_ms INT NULL,
  total_ms INT NULL,
  prompt_tokens INT NULL,
  tokens INT NULL,
  tokens_per_second DOUBLE NULL,
  auto_pass TINYINT NULL,
  score TINYINT NULL,
  scored_by BIGINT NULL,
  KEY idx_ai_bench_results_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Skills: written instructions the AI loads for particular tasks (Setup ->
-- Skills). content is the whole SKILL.md (frontmatter + steps); name and
-- description are copied from its frontmatter for listing.
CREATE TABLE IF NOT EXISTS ai_skills (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  description VARCHAR(1024) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  module_tag VARCHAR(32) NULL,
  audience VARCHAR(16) NOT NULL DEFAULT 'user',
  enabled TINYINT NOT NULL DEFAULT 1,
  created_by BIGINT NULL,
  updated_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_skills_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_skill_files (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  skill_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  UNIQUE KEY uq_ai_skill_files_name (skill_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every saved version of a skill: its whole text and files as they were, who
-- saved it and when (Setup -> Skills -> History; a version can be restored,
-- which saves it again as a new version). Kept when the skill is deleted.
CREATE TABLE IF NOT EXISTS ai_skill_versions (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  skill_id BIGINT NOT NULL,
  version INT NOT NULL,
  name VARCHAR(64) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  files MEDIUMTEXT NULL,
  module_tag VARCHAR(32) NULL,
  audience VARCHAR(16) NOT NULL DEFAULT 'standard',
  action VARCHAR(80) NOT NULL,
  saved_by BIGINT NULL,
  saved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_skill_versions (skill_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Which skill (or skill file) was loaded for which answer. The answer id is the
-- id of the answer in the person's own chat; no question or answer text here.
CREATE TABLE IF NOT EXISTS ai_skill_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  answer_id CHAR(36) NOT NULL,
  user_id BIGINT NULL,
  skill VARCHAR(64) NOT NULL,
  file_name VARCHAR(100) NULL,
  keyword VARCHAR(32) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_skill_log_answer (answer_id),
  KEY idx_ai_skill_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who created, changed, switched on or off, or deleted which skill.
CREATE TABLE IF NOT EXISTS ai_skill_audit (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  skill VARCHAR(64) NOT NULL,
  action VARCHAR(80) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Safety and scope checks (safety.js): one row per check, with no question or
-- answer text. stage: question, scope, answer (the final check of an answer,
-- which the asker waits for) or answer_stream (checks while it is written).
-- result: pass, blocked, self_harm, out_of_scope or error.
CREATE TABLE IF NOT EXISTS ai_safety_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  answer_id CHAR(36) NOT NULL,
  user_id BIGINT NULL,
  level VARCHAR(16) NOT NULL,
  stage VARCHAR(16) NOT NULL,
  result VARCHAR(16) NOT NULL,
  label VARCHAR(16) NULL,
  categories VARCHAR(200) NULL,
  ms INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_safety_log_answer (answer_id),
  KEY idx_ai_safety_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every tool use, per answer: which tool, and what it was used on when that is
-- a shared resource (a doc or skill name). Never the question, the arguments
-- or the result.
CREATE TABLE IF NOT EXISTS ai_tool_use (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  answer_id CHAR(36) NOT NULL,
  user_id BIGINT NULL,
  level VARCHAR(16) NULL,
  tool VARCHAR(40) NOT NULL,
  target VARCHAR(100) NULL,
  ok TINYINT NOT NULL DEFAULT 1,
  keyword VARCHAR(32) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_tool_use_answer (answer_id),
  KEY idx_ai_tool_use_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Speech to text (the chat's microphone): one row per recording, no text.
CREATE TABLE IF NOT EXISTS ai_transcribe_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  seconds_audio DOUBLE NULL,
  ms INT NOT NULL DEFAULT 0,
  ok TINYINT NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_transcribe_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Read-only database tools (developers only): every query, with who ran it.
CREATE TABLE IF NOT EXISTS ai_db_query_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  answer_id CHAR(36) NULL,
  user_id BIGINT NULL,
  db VARCHAR(16) NOT NULL,
  query MEDIUMTEXT NOT NULL,
  rows_returned INT NOT NULL DEFAULT 0,
  ms INT NOT NULL DEFAULT 0,
  ok TINYINT NOT NULL DEFAULT 1,
  error VARCHAR(300) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_db_query_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Background jobs from other programs (Nucleo), one row per request, refused
-- ones included. Never the text, the images or the answer.
CREATE TABLE IF NOT EXISTS ai_job_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_id CHAR(36) NOT NULL,
  service VARCHAR(32) NOT NULL,
  purpose VARCHAR(120) NULL,
  username VARCHAR(64) NULL,
  user_id BIGINT NULL,
  job_ref VARCHAR(200) NULL,
  request_id VARCHAR(200) NULL,
  level VARCHAR(16) NULL,
  kind VARCHAR(16) NULL,
  keyword VARCHAR(32) NULL,
  status VARCHAR(16) NOT NULL,
  code VARCHAR(32) NULL,
  images INT NULL,
  prompt_tokens INT NULL,
  completion_tokens INT NULL,
  guard VARCHAR(300) NULL,
  redactions INT NULL,
  queue_ms INT NULL,
  first_token_ms INT NULL,
  duration_ms INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_job_log_created (created_at),
  KEY idx_ai_job_log_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who the AI is and its field (Setup -> Identity): every saved text, newest =
-- the one in use. Put in the system prompt of every chat. No row: the default
-- text in code (backend/lib/identity.js).
CREATE TABLE IF NOT EXISTS ai_identity_versions (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  version INT NOT NULL,
  content TEXT NOT NULL,
  action VARCHAR(80) NOT NULL,
  saved_by BIGINT NULL,
  saved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_identity_versions (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A person's click on "Yes, queue it" for a cryoSPARC job plan, recorded by the
-- AI backend when it accepts the click (backend/lib/clicks.js). The CryoEM module
-- reads it once, as the same person, before it starts the job
-- (GET /ai/external/clicks/:token), so it checks the click itself.
CREATE TABLE IF NOT EXISTS ai_click_confirmations (
  token VARCHAR(64) NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  plan_id VARCHAR(128) NOT NULL,
  chat_id VARCHAR(64) NULL,
  answer_id VARCHAR(64) NULL,
  confirmation VARCHAR(64) NOT NULL,
  clicked_at DATETIME(3) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  used_at DATETIME(3) NULL,
  used_by VARCHAR(40) NULL,
  KEY idx_ai_click_confirmations_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Drafts another module asked for, as a person (the CryoEM module's "Write with
-- AI" for Materials and methods; POST /ai/external/drafts). The text is never
-- here: the draft is written as a chat in the person's own AI storage, and this
-- row only says which chat, for which record, and its state. Kept until the
-- module collects it (DELETE) or 30 days, then the chat goes to the trash.
CREATE TABLE IF NOT EXISTS ai_drafts (
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  caller VARCHAR(32) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  experiment_id VARCHAR(64) NOT NULL,
  line_id VARCHAR(64) NULL,
  chat_id CHAR(36) NOT NULL,
  generation_id CHAR(36) NULL,
  state VARCHAR(16) NOT NULL,
  error VARCHAR(300) NULL,
  created_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  KEY idx_ai_drafts_user (user_id, caller, experiment_id),
  KEY idx_ai_drafts_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Live camera sessions (lib/live.js): one row when a session opens or closes, and one per turn.
-- Locate calls (lib/locate.js): one row each, event "locate"; action_type is the kind found
-- ("none" when nothing), dx/dy the loop's centre in pixels, done whether it was found.
-- Never the frames, the operator's note or the model's text.
CREATE TABLE IF NOT EXISTS ai_live_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  session_id CHAR(36) NOT NULL,
  event VARCHAR(8) NOT NULL,
  turn INT NULL,
  service VARCHAR(32) NOT NULL,
  user_id BIGINT NOT NULL,
  operator VARCHAR(100) NULL,
  instrument VARCHAR(200) NOT NULL,
  skill VARCHAR(64) NOT NULL,
  keyword VARCHAR(64) NULL,
  think VARCHAR(4) NULL,
  frame_seq BIGINT NULL,
  frames TINYINT NULL,
  action_type VARCHAR(32) NULL,
  dx DOUBLE NULL,
  dy DOUBLE NULL,
  gain DOUBLE NULL,
  confidence DOUBLE NULL,
  done TINYINT NULL,
  stop_reason VARCHAR(16) NULL,
  status VARCHAR(16) NOT NULL,
  code VARCHAR(32) NULL,
  prompt_tokens INT NULL,
  completion_tokens INT NULL,
  first_token_ms INT NULL,
  duration_ms INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ai_live_log_session (session_id, turn),
  KEY idx_ai_live_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Live-turn benchmark runs (lib/liveBench.js): per run the skill, model, thinking mode, score and
-- times, and per case the verdict and the action (no frames, no model text).
CREATE TABLE IF NOT EXISTS ai_live_bench_runs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  skill VARCHAR(64) NOT NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'module',
  keyword VARCHAR(64) NULL,
  think VARCHAR(4) NOT NULL,
  cases INT NOT NULL,
  passed INT NOT NULL,
  median_ms INT NULL,
  p95_ms INT NULL,
  results_json MEDIUMTEXT NOT NULL,
  user_id BIGINT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ai_live_bench_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Training-data bank (lib/trainingBank.js): one row per example written under the bank's folder
-- (<root>/<area>/<task>/<id>/ raw.*, marked.jpg, meta.json). Nothing here names a project, a sample
-- or a person, except reviewed_by (the MFF user who accepted or rejected it, never written to disc).
-- session_code is a keyed hash of the source's session key, which is not stored.
CREATE TABLE IF NOT EXISTS ai_tb_examples (
  id CHAR(36) NOT NULL PRIMARY KEY,
  schema_version SMALLINT NOT NULL,
  area VARCHAR(16) NOT NULL,
  task VARCHAR(96) NOT NULL,
  source_app VARCHAR(32) NOT NULL,
  source_version VARCHAR(32) NULL,
  via VARCHAR(8) NOT NULL,
  caller VARCHAR(32) NOT NULL,
  instrument VARCHAR(64) NULL,
  session_code CHAR(18) NOT NULL,
  day CHAR(10) NOT NULL,
  label_kind VARCHAR(8) NOT NULL,
  label_classes VARCHAR(255) NULL,
  labelled_by VARCHAR(12) NOT NULL,
  raw_file VARCHAR(8) NOT NULL,
  raw_type VARCHAR(16) NOT NULL,
  width INT NOT NULL,
  height INT NOT NULL,
  channels TINYINT NOT NULL,
  bit_depth TINYINT NOT NULL,
  dtype VARCHAR(12) NOT NULL,
  raw_bytes BIGINT NOT NULL,
  raw_sha256 CHAR(64) NOT NULL,
  input_sha256 CHAR(64) NOT NULL,
  stripped_json TEXT NULL,
  folder VARCHAR(400) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'unchecked',
  review_note VARCHAR(500) NULL,
  reviewed_by BIGINT NULL,
  reviewed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ai_tb_examples_input (caller, area, task, input_sha256),
  KEY idx_ai_tb_examples_task (area, task, status),
  KEY idx_ai_tb_examples_session (session_code),
  KEY idx_ai_tb_examples_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Files sent in chunks before their example (an hour at most; then removed).
CREATE TABLE IF NOT EXISTS ai_tb_uploads (
  id CHAR(36) NOT NULL PRIMARY KEY,
  caller VARCHAR(32) NOT NULL,
  bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  type VARCHAR(16) NOT NULL,
  received BIGINT NOT NULL DEFAULT 0,
  next_index INT NOT NULL DEFAULT 0,
  path VARCHAR(400) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ai_tb_uploads_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Frozen, numbered dataset versions of one area/task (<root>/_datasets/<area>/<task>/v<N>/), and
-- which examples each holds, in which split. Never changed once made.
CREATE TABLE IF NOT EXISTS ai_tb_datasets (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  area VARCHAR(16) NOT NULL,
  task VARCHAR(96) NOT NULL,
  version INT NOT NULL,
  kind VARCHAR(8) NOT NULL,
  format VARCHAR(8) NOT NULL,
  examples INT NOT NULL,
  unreviewed_auto INT NOT NULL DEFAULT 0,
  sessions INT NOT NULL,
  train INT NOT NULL,
  val INT NOT NULL,
  test INT NOT NULL,
  folder VARCHAR(400) NOT NULL,
  note VARCHAR(500) NULL,
  created_by BIGINT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ai_tb_datasets_version (area, task, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_tb_dataset_examples (
  dataset_id BIGINT NOT NULL,
  example_id CHAR(36) NOT NULL,
  split VARCHAR(5) NOT NULL,
  PRIMARY KEY (dataset_id, example_id),
  KEY idx_ai_tb_dataset_examples_example (example_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The AI's cryoSPARC runs (backend/lib/cryoRuns.js). The CryoEM module keeps the run itself (its steps, the jobs
-- queued, the Stop); this row only says which person and chat it belongs to, where the AI's own report goes, and how
-- far the AI got (the 2D round, the class count to repeat).
CREATE TABLE IF NOT EXISTS ai_cryo_runs (
  run_id VARCHAR(64) NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  chat_id VARCHAR(64) NULL,
  project VARCHAR(16) NULL,
  workspace VARCHAR(16) NULL,
  dataset_id BIGINT NULL,
  origin VARCHAR(16) NOT NULL DEFAULT 'chat',
  state VARCHAR(16) NOT NULL DEFAULT 'running',
  round INT NOT NULL DEFAULT 0,
  classes_count INT NULL,
  note VARCHAR(255) NULL,
  diameter_a DECIMAL(7,1) NULL,
  plan MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_cryo_runs_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoEM's wake-ups for a run (POST /ai/external/cryoem/run-events), stored once each (run, step, status), then
-- handled; one the AI could not handle yet (the model being changed) is tried again.
CREATE TABLE IF NOT EXISTS ai_cryo_run_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_key VARCHAR(128) NOT NULL,
  run_id VARCHAR(64) NOT NULL,
  user_id BIGINT NOT NULL,
  body MEDIUMTEXT NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'pending',
  tries INT NOT NULL DEFAULT 0,
  next_at DATETIME NULL,
  note VARCHAR(500) NULL,
  received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  handled_at DATETIME NULL,
  UNIQUE KEY uq_ai_cryo_run_events (event_key),
  KEY idx_ai_cryo_run_events_state (state, next_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Each 2D class the AI kept or dropped, with its reason (the vision model's view and the numbers).
CREATE TABLE IF NOT EXISTS ai_cryo_class_decisions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id VARCHAR(64) NULL,
  user_id BIGINT NOT NULL,
  project VARCHAR(16) NOT NULL,
  job VARCHAR(16) NOT NULL,
  class_number INT NOT NULL,
  kept TINYINT(1) NOT NULL,
  verdict VARCHAR(16) NOT NULL,
  clarity TINYINT NOT NULL,
  particles BIGINT NULL,
  resolution_a DECIMAL(6,2) NULL,
  reason VARCHAR(1000) NOT NULL,
  decided_at DATETIME NOT NULL,
  KEY idx_ai_cryo_class_decisions_job (project, job),
  KEY idx_ai_cryo_class_decisions_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every 2D iteration of an AI run: the settings it ran with, its numbers, whether it was a significant gain, and what
-- the AI decided next and why (the user's design: two 2D stages, each tuned by iteration, with limits).
CREATE TABLE IF NOT EXISTS ai_cryo_iterations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  stage CHAR(1) NOT NULL,
  iteration INT NOT NULL,
  job VARCHAR(16) NOT NULL,
  params TEXT NULL,
  metrics TEXT NULL,
  gain VARCHAR(500) NULL,
  decision VARCHAR(16) NOT NULL,
  reason VARCHAR(2000) NULL,
  gpu_seconds INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_cryo_iterations_run (run_id, id),
  UNIQUE KEY uq_ai_cryo_iterations (run_id, stage, iteration, job)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
