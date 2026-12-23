const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { verifyToken, isSuperAdmin, isSystemAdmin } = require('../middleware/auth');

const { ALLOWED_ROLES, DEPARTMENT_ROLES, validPassword, validateId } = require('../utils/validation');
router.param('id', validateId);

// 搜索用户 (所有登录用户可用，用于成果录入选择作者)
router.get('/search', verifyToken, async (req, res) => {
    const { keyword, leaderOnly } = req.query;
    if (!keyword) return res.json([]);
    try {
        let query = `
            SELECT id, username as phone, real_name, department 
            FROM users 
            WHERE (username ILIKE $1 OR real_name ILIKE $1)
        `;
        const params = [`%${keyword}%`];

        if (leaderOnly === 'true') {
            // 获取所有领导层部门
            const leaderDeptsRes = await db.query('SELECT name FROM dict_leader_departments');
            const leaderDepts = leaderDeptsRes.rows.map(r => r.name);
            
            if (leaderDepts.length > 0) {
                query += ` AND department = ANY($${params.length + 1})`;
                params.push(leaderDepts);
            } else {
                // 如果没有配置领导层部门，则返回空
                return res.json([]);
            }
        }

        query += ` LIMIT 20`;
        const result = await db.query(query, params);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

// 获取所有待定状态用户的手机号列表 (用于前端标红显示)
router.get('/pending-list', verifyToken, async (req, res) => {
    try {
        const result = await db.query('SELECT username FROM users WHERE dept_status = \'pending\'');
        const phones = result.rows.map(row => row.username);
        res.json(phones);
    } catch (err) {
        res.status(500).json({ message: '服务器错误' });
    }
});

// 获取所有用户列表 (系统管理员：超管或维护员)
router.get('/', verifyToken, isSystemAdmin, async (req, res) => {
    const { keyword } = req.query;
    try {
        let query = 'SELECT id, username, role, real_name, department, dept_status, created_at FROM users WHERE 1=1';
        const params = [];
        
        if (keyword) {
            query += ` AND (username ILIKE $1 OR real_name ILIKE $1 OR department ILIKE $1)`;
            params.push(`%${keyword}%`);
        }
        
        query += ' ORDER BY created_at DESC';
        const result = await db.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: '服务器错误' });
    }
});

const nextVersion = 'CASE WHEN token_version >= 2000000000 THEN 1 ELSE COALESCE(token_version, 0) + 1 END';

function validateUser({ username, role, department, password }, creating) {
    if (typeof username !== 'string' || !/^1[3-9]\d{9}$/.test(username)) return '手机号格式不正确';
    if (!ALLOWED_ROLES.has(role)) return '无效的用户角色';
    if (DEPARTMENT_ROLES.has(role) && (typeof department !== 'string' || !department.trim())) {
        return '该角色必须指定部门';
    }
    // 编辑时空密码表示保留原密码。
    if ((creating || (password != null && password !== '')) && !validPassword(password)) {
        return '密码长度至少为6位';
    }
}

async function departmentStatus(role, department) {
    if (!DEPARTMENT_ROLES.has(role)) return 'verified';
    const result = await db.query('SELECT 1 FROM departments WHERE name = $1', [department]);
    return result.rows.length ? 'verified' : 'pending';
}

function userError(err, res, next) {
    if (err.code === '23505') return res.status(400).json({ message: '该手机号已注册' });
    next(err);
}

// 创建新用户 (仅超管)
router.post('/', verifyToken, isSuperAdmin, async (req, res, next) => {
    const message = validateUser(req.body || {}, true);
    if (message) return res.status(400).json({ message });
    const { username, password, role, real_name, department } = req.body;
    try {
        const deptStatus = await departmentStatus(role, department);
        const passwordHash = await bcrypt.hash(password, 10);
        const result = await db.query(
            'INSERT INTO users (username, password_hash, role, real_name, department, dept_status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, username, role, real_name, department, dept_status',
            [username, passwordHash, role, real_name, department || null, deptStatus]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        userError(err, res, next);
    }
});

router.put('/:id', verifyToken, isSystemAdmin, async (req, res, next) => {
    const { id } = req.params;
    const { username, role, real_name, department, password } = req.body || {};
    if (req.user.role === 'maintainer') {
        const target = await db.query('SELECT role FROM users WHERE id = $1', [id]);
        if (!target.rows.length) return res.status(404).json({ message: '用户不存在' });
        if (['super_admin', 'maintainer'].includes(target.rows[0].role)) {
            return res.status(403).json({ message: '无权修改此用户' });
        }
        if (!validPassword(password)) return res.status(400).json({ message: '密码长度至少为6位' });

        // 哈希期间目标角色可能变更，写入时再次检查。
        const result = await db.query(
            `UPDATE users SET password_hash = $1, token_version = ${nextVersion}
             WHERE id = $2 AND role NOT IN ('super_admin', 'maintainer')`,
            [await bcrypt.hash(password, 10), id]
        );
        if (!result.rowCount) return res.status(403).json({ message: '无权修改此用户' });
        return res.json({ message: '密码重置成功' });
    }

    const message = validateUser(req.body || {}, false);
    if (message) return res.status(400).json({ message });
    try {
        const deptStatus = await departmentStatus(role, department);
        const passwordHash = password ? await bcrypt.hash(password, 10) : null;
        // PostgreSQL 17 对同一参数在赋值与 IS DISTINCT FROM 中的类型推断不同，需显式指定类型
        const result = await db.query(
            `UPDATE users SET username=$1, role=$2, real_name=$3, department=$4, dept_status=$5,
                password_hash = COALESCE($6, password_hash),
                token_version = CASE WHEN role IS DISTINCT FROM $2::varchar OR $6 IS NOT NULL
                    THEN ${nextVersion} ELSE token_version END
             WHERE id=$7`,
            [username, role, real_name, department || null, deptStatus, passwordHash, id]
        );
        if (!result.rowCount) return res.status(404).json({ message: '用户不存在' });
        res.json({ message: '修改成功' });
    } catch (err) {
        userError(err, res, next);
    }
});

router.delete('/:id', verifyToken, isSuperAdmin, async (req, res) => {
    const { id } = req.params;
    if (Number(id) === req.user.id) {
        return res.status(400).json({ message: '不能删除当前登录账号' });
    }
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id]);
        const linked = await client.query('SELECT id FROM achievements WHERE user_id = $1 LIMIT 1', [id]);
        if (linked.rows.length) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: '该用户有关联的成果数据，无法直接删除。请先处理关联数据。' });
        }
        await client.query('UPDATE audit_logs SET user_id = NULL WHERE user_id = $1', [id]);
        await client.query('UPDATE notifications SET publisher_id = NULL WHERE publisher_id = $1', [id]);
        await client.query('UPDATE achievement_report SET approver_id = NULL WHERE approver_id = $1', [id]);
        await client.query('DELETE FROM users WHERE id = $1', [id]);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    res.json({ message: '删除成功' });
});

module.exports = router;
