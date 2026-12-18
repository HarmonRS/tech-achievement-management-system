-- 生产环境增量迁移脚本 (2026-12-18)
-- 目标：修复用户删除外键冲突、扩容审计日志字段、补齐详情分表/日志/成果核心索引
-- 可重复执行（幂等），建议执行前先通过 pg_dump 备份 stsystem 数据库

BEGIN;

-- 1. 扩容 audit_logs 易截断字段
ALTER TABLE audit_logs ALTER COLUMN real_name TYPE VARCHAR(100);
ALTER TABLE audit_logs ALTER COLUMN ip_address TYPE VARCHAR(100);

-- 2. 将关联 users(id) 的外键改为 ON DELETE SET NULL，避免删除已操作过系统的用户报外键错误
ALTER TABLE achievement_report DROP CONSTRAINT IF EXISTS achievement_report_approver_id_fkey;
ALTER TABLE achievement_report
    ADD CONSTRAINT achievement_report_approver_id_fkey
    FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_user_id_fkey;
ALTER TABLE audit_logs
    ADD CONSTRAINT audit_logs_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_publisher_id_fkey;
ALTER TABLE notifications
    ADD CONSTRAINT notifications_publisher_id_fkey
    FOREIGN KEY (publisher_id) REFERENCES users(id) ON DELETE SET NULL;

-- 3. 核心业务索引
CREATE INDEX IF NOT EXISTS idx_achievements_date ON achievements(achievement_date);
CREATE INDEX IF NOT EXISTS idx_achievements_created_at ON achievements(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_achievements_assigned_depts_gin ON achievements USING GIN (assigned_departments);

CREATE INDEX IF NOT EXISTS idx_achievement_attachments_aid ON achievement_attachments(achievement_id);
CREATE INDEX IF NOT EXISTS idx_notification_attachments_nid ON notification_attachments(notification_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_username ON audit_logs(username);
CREATE INDEX IF NOT EXISTS idx_audit_logs_description ON audit_logs(description);

-- 4. 详情分表 achievement_id 索引（先建普通索引确保线上即使存在历史重复行也不会阻塞迁移；
--    如需升级为唯一索引，请先核查无重复 achievement_id 后再建 UNIQUE INDEX）
CREATE INDEX IF NOT EXISTS idx_achievement_paper_aid ON achievement_paper(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_project_aid ON achievement_project(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_award_aid ON achievement_award(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_standard_aid ON achievement_standard(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_monograph_aid ON achievement_monograph(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_report_aid ON achievement_report(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_plan_aid ON achievement_plan(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_patent_aid ON achievement_patent(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_transformation_aid ON achievement_transformation(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_software_aid ON achievement_software(achievement_id);
CREATE INDEX IF NOT EXISTS idx_achievement_forest_seed_aid ON achievement_forest_seed(achievement_id);

COMMIT;
