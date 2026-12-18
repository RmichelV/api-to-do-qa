-- 009: optional WOMS/PA task link stored with the saved QA.
-- Existing records remain valid and have no task link.
ALTER TABLE qa_records
  ADD COLUMN woms_task_link VARCHAR(2048) NULL AFTER page_url;
