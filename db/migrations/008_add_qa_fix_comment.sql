-- 008: qa_fix_comment (table-updates F1). The owner of a QA writes what they
-- fixed, only after the QA Shadow closed the QA, and may edit it again while
-- it stays closed. Shadow and Admin read it (read-only) in their lists and
-- in the CSV.
--
-- One logical change, additive only, no DROP (production migrates as
-- qa_migrator). Existing rows get NULL: no fix comment yet.
ALTER TABLE qa_records
  ADD COLUMN qa_fix_comment TEXT NULL AFTER qa_comment;
