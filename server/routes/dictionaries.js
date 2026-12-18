const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, isSystemAdmin } = require('../middleware/auth');

const { validateId } = require('../utils/validation');
router.param('id', validateId);

// 定义允许管理的字典表映射
const tableMap = {
    __proto__: null,
    'departments': 'departments',
    'organizations': 'dict_organizations',
    'award-types': 'dict_award_types',
    'award-levels': 'dict_award_levels',
    'paper-types': 'dict_paper_types',
    'standard-types': 'dict_standard_types',
    'project-categories': 'dict_project_categories',
    'leader-departments': 'dict_leader_departments',
    'forest-seed-abbrs': 'dict_forest_seed_abbrs'
};

// 特殊接口：公开获取部门列表 (用于注册页面，无需登录)
router.get('/departments', async (req, res) => {
    try {
        const result = await db.query('SELECT * FROM departments ORDER BY id ASC');
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

// 通用获取接口 (登录用户即可访问，用于下拉框)
router.get('/:type', verifyToken, async (req, res) => {
    const tableName = tableMap[req.params.type];
    if (!tableName) return res.status(404).json({ message: '未知的字典类型' });

    try {
        const result = await db.query(`SELECT * FROM ${tableName} ORDER BY id ASC`);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

// 通用添加接口 (系统管理员：超管或维护员)
router.post('/:type', verifyToken, isSystemAdmin, async (req, res) => {
    const tableName = tableMap[req.params.type];
    if (!tableName) return res.status(404).json({ message: '未知的字典类型' });

    const { name } = req.body;
    if (!name) return res.status(400).json({ message: '名称不能为空' });

    try {
        const result = await db.query(
            `INSERT INTO ${tableName} (name) VALUES ($1) RETURNING *`,
            [name]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ message: '该项已存在' });
        }
        res.status(500).json({ message: '服务器错误' });
    }
});

// 修改和删除使用同一份引用关系。表名和列名仅来自内部白名单。
const references = {
    organizations: [
        ['achievement_award', 'award_unit'],
        ['achievement_project', 'source'],
        ['achievement_monograph', 'publisher'],
        ['achievement_software', 'owner_unit'],
        ['achievement_paper', 'first_unit']
    ],
    'award-types': [['achievement_award', 'award_type']],
    'award-levels': [['achievement_award', 'award_level']],
    'paper-types': [['achievement_paper', 'paper_type']],
    'standard-types': [['achievement_standard', 'standard_type']],
    'project-categories': [
        ['achievement_project', 'project_category'],
        ['achievement_transformation', 'project_category']
    ],
    'forest-seed-abbrs': [['achievement_forest_seed', 'cert_no_abbr']]
};

async function updateReferences(client, type, oldName, newName) {
    const values = [oldName, newName];
    if (type === 'departments') {
        await client.query(
            `UPDATE users SET department = $2,
                dept_status = CASE WHEN $2 = '待定' THEN 'pending' ELSE dept_status END
             WHERE department = $1`, values
        );
        await client.query(
            'UPDATE achievements SET assigned_departments = array_replace(assigned_departments, $1, $2) WHERE $1 = ANY(assigned_departments)',
            values
        );
    }
    for (const [table, column] of references[type] || []) {
        await client.query(`UPDATE ${table} SET ${column} = $2 WHERE ${column} = $1`, values);
    }
}

async function changeItem(req, res) {
    const { type, id } = req.params;
    const table = tableMap[type];
    if (!table) return res.status(404).json({ message: '未知的字典类型' });

    const deleting = req.method === 'DELETE';
    const newName = deleting ? '待定' : typeof req.body?.name === 'string' && req.body.name.trim();
    if (!newName) return res.status(400).json({ message: '名称不能为空' });

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        const current = await client.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
        if (!current.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: '记录不存在' });
        }
        const oldName = current.rows[0].name;
        if (oldName === '待定' || (!deleting && newName === '待定')) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: '系统保留项“待定”不能修改或删除' });
        }

        let item = current.rows[0];
        if (!deleting && oldName !== newName) {
            const updated = await client.query(`UPDATE ${table} SET name = $1 WHERE id = $2 RETURNING *`, [newName, id]);
            item = updated.rows[0];
        }
        if (oldName !== newName) await updateReferences(client, type, oldName, newName);
        if (deleting) await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
        await client.query('COMMIT');
        res.json(deleting ? { message: '删除成功，关联数据已同步为“待定”' } : item);
    } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505') return res.status(400).json({ message: '名称已存在' });
        throw err;
    } finally {
        client.release();
    }
}

router.put('/:type/:id', verifyToken, isSystemAdmin, changeItem);
router.delete('/:type/:id', verifyToken, isSystemAdmin, changeItem);

module.exports = router;
