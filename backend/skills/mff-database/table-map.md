# Table map: what the main tables hold

One line per table. For a table not listed: `SHOW TABLES FROM <db>`, then `DESCRIBE <db>.<table>`.
Each module's own lines are kept right by that module; a module missing here: use SHOW TABLES and DESCRIBE.

## Core: database MFF_core (development: its _dev copy)
- setup_users: people (username, first/last name, e-mail, account type, active). Never select its password or MFA columns.
- setup_roles: the roles (developer, administrator, facility_manager, facility_staff, facility_superuser, facility_user).
- setup_user_roles: which user has which role (user_id, role_id).
- setup_groups: research groups (group_name, pi_name, pi_email, archived_at).
- setup_group_pis: the PIs of each group (group_id, user_id, is_primary).
- setup_job_positions: job positions (PhD student, Postdoc, PI, ...).
- setup_user_preferences: each user's preferences.
- setup_page_access, setup_module_access, setup_module_access_roles: who may open which page or module.
- setup_registration_claims, core_user_merge_log: registrations waiting to be merged into a no-login record, and the merges done.
- core_settings: facility-wide settings, one row per key.
- core_file_uploads, core_file_roles: uploaded files (encrypted; never read their content here) and who may open them.
- core_announcements, core_notifications: announcements and notifications.
- core_tickets, core_ticket_responses: help-desk tickets and their replies.
- core_comments, core_shares: comments on, and shares of, items across modules.
- core_page_state: each user's remembered page state.
- core_module_background_audit: every call a module made as a user (callModuleAsUser), allowed or refused.
- core_nucleo_jobs: jobs modules asked Nucleo to run.
- core_app_branding, core_deployment_mode: branding and install mode.
- Never: setup_password_resets, setup_mfa_*, core_refresh_tokens (secrets).

## Module ai: database mff_module_ai
- ai_usage: one row per answer (user, model, tokens, time, status).
- ai_tool_use: every tool used per answer (tool, target, ok).
- ai_skill_log: every skill (and skill file) read per answer.
- ai_skills, ai_skill_files, ai_skill_versions, ai_skill_audit: the skills, their reference files, every saved version, who changed what.
- ai_safety_log: guard and scope checks that did not pass.
- ai_db_query_log: every database query the AI ran (who, query, rows, result).
- ai_job_log, ai_transcribe_log: jobs run for the AI, and speech-to-text uses.
- ai_settings: the module's settings (one row per key, JSON value).
- ai_model_switch_log, ai_benchmark_*: model changes and benchmark runs.
- Chats are NOT in the database: they are files in each person's storage.

## Other modules: database mff_module_<id>
Tables start with the module id (cryoem_, slurm_, mx_, bookings_, finance_, ...). Prefer the module's tools and docs:
for cryoSPARC projects, workspaces and jobs use cryosparc_projects and cryosparc_jobs, not cryoem_* tables.
Finance tables: only for developers and facility staff.
