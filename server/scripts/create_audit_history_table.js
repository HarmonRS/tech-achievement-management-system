const db = require('../db');

// 审核历史表：记录每一次通过、驳回和重新提交，供提交人与管理员查看过程
// 可重复执行；服务启动时 achievements 路由也会幂等创建该表，此脚本用于手工迁移与核对
async function createTable() {
    const client = await db.pool.connect();
    try {
        console.log('开始创建审核历史表...');
        await client.query('BEGIN');

        await client.query(`
            CREATE TABLE IF NOT EXISTS achievement_audit_history (
                id SERIAL PRIMARY KEY,
                achievement_id INTEGER NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
                action VARCHAR(20) NOT NULL,
                comment TEXT,
                auditor_id INTEGER,
                auditor_name VARCHAR(100),
                created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
            );
        `);
        console.log('achievement_audit_history 表创建成功');

        await client.query(`
            CREATE INDEX IF NOT EXISTS idx_audit_history_achievement
                ON achievement_audit_history(achievement_id);
        `);
        console.log('索引创建成功');

        await client.query('COMMIT');
        console.log('完成');
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('创建表失败:', err);
    } finally {
        client.release();
        process.exit();
    }
}

createTable();
