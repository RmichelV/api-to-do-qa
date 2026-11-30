-- 007: qa_purge_log (PLAN F8 / D40). The Admin deletes a finished month of
-- QA records by hand from the "All QA" screen (no timer); every deletion is
-- recorded here: which month, how many QA, their Task IDs, who did it and
-- when. The deleted records themselves are gone (qa_record_bugs follow them
-- through ON DELETE CASCADE), so this table is the only trace left.
--
-- Conventions from 001: id CHAR(36) ascii, DATETIME(3) in UTC set by the
-- app, utf8mb4_unicode_ci. deleted_by references users (RESTRICT): users are
-- never deleted, so the author of a deletion always resolves to a name.
-- One logical change, no DROP (production migrates as qa_migrator).
CREATE TABLE qa_purge_log (
  id             CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  month          CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  deleted_count  INT NOT NULL,
  task_ids       JSON NOT NULL,
  deleted_by     CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  deleted_at     DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY qa_purge_log_deleted_at_idx (deleted_at),
  CONSTRAINT qa_purge_log_deleted_by_fk FOREIGN KEY (deleted_by) REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
