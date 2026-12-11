const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, isSuperAdmin } = require('../middleware/auth');

// 获取所有部门列表 (公开或登录用户)
router.get('/', async (req, res) => {
    try {
        const result = await db.query('SELECT * FROM departments ORDER BY name ASC');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: '服务器错误' });
    }
});

// 添加新部门 (仅超管)
router.post('/', verifyToken, isSuperAdmin, async (req, res) => {
    const { name } = req.body;
    if (!name) return res.status(400).json({ message: '部门名称不能为空' });
    
    try {
        const result = await db.query(
            'INSERT INTO departments (name) VALUES ($1) RETURNING *',
            [name]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(400).json({ message: '部门已存在' });
        }
        res.status(500).json({ message: '服务器错误' });
    }
});

// 删除部门 (仅超管)
router.delete('/:id', verifyToken, isSuperAdmin, async (req, res) => {
    const { id } = req.params;
    try {
        // 获取部门名称
        const deptResult = await db.query('SELECT name FROM departments WHERE id = $1', [id]);
        if (deptResult.rows.length === 0) return res.status(404).json({ message: '部门不存在' });
        
        const deptName = deptResult.rows[0].name;

        // 删除部门
        await db.query('DELETE FROM departments WHERE id = $1', [id]);

        // 标记 users 表中属于该部门的用户为待确认
        await db.query(
            "UPDATE users SET dept_status = 'pending' WHERE department = $1",
            [deptName]
        );

        res.json({ message: '删除成功，相关用户部门状态已设为待确认' });
    } catch (err) {
        res.status(500).json({ message: '服务器错误' });
    }
});

module.exports = router;
