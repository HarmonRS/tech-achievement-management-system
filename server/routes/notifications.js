const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { pagination, validateId } = require('../utils/validation');
const db = require('../db');
const { verifyToken, isSystemAdmin } = require('../middleware/auth');

const { sanitizeNotificationHtml } = require('../utils/notificationHtml');
const { getUploadRootDir, findFile, cleanupUploadedFiles, removeStoredFiles } = require('../utils/uploadPaths');

router.param('id', validateId);

// 配置 Multer 用于文件上传
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadDir = getUploadRootDir();
        // 确保目录存在
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, 'notify-' + uniqueSuffix + path.extname(file.originalname));
    }
});

const allowedExtensions = [
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.txt', '.jpg', '.jpeg', '.png', '.zip', '.rar', '.7z'
];

const MAX_NOTIFICATION_FILE_SIZE = Number(process.env.NOTIFY_MAX_FILE_SIZE || 20 * 1024 * 1024);
const MAX_NOTIFICATION_FILES = Number(process.env.NOTIFY_MAX_FILES || 10);

const upload = multer({
    storage: storage,
    limits: {
        fileSize: MAX_NOTIFICATION_FILE_SIZE,
        files: MAX_NOTIFICATION_FILES
    },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowedExtensions.includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error(`Unsupported file type (${ext}).`));
        }
    }
});

// 获取通知列表 (所有登录用户)
router.get('/', verifyToken, async (req, res) => {
    const { keyword } = req.query;
    const { page, limit, offset } = pagination(req.query, 10, 100);

    try {
        let query = 'SELECT n.*, u.real_name as publisher_real_name FROM notifications n LEFT JOIN users u ON n.publisher_id = u.id WHERE 1=1';
        let countQuery = 'SELECT COUNT(*) FROM notifications WHERE 1=1';
        const params = [];

        if (keyword) {
            query += ` AND (title ILIKE $${params.length + 1} OR content ILIKE $${params.length + 1})`;
            countQuery += ` AND (title ILIKE $${params.length + 1} OR content ILIKE $${params.length + 1})`;
            params.push(`%${keyword}%`);
        }

        query += ` ORDER BY is_top DESC, created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
        
        const countRes = await db.query(countQuery, params);
        const total = parseInt(countRes.rows[0].count);

        const result = await db.query(query, [...params, limit, offset]);
        
        res.json({
            list: result.rows.map(row => ({ ...row, content: sanitizeNotificationHtml(row.content) })),
            total,
            page,
            totalPages: Math.ceil(total / limit)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

// 获取通知详情 (所有登录用户)
router.get('/:id', verifyToken, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await db.query('SELECT n.*, u.real_name as publisher_real_name FROM notifications n LEFT JOIN users u ON n.publisher_id = u.id WHERE n.id = $1', [id]);
        if (result.rows.length === 0) return res.status(404).json({ message: '通知不存在' });
        
        const notification = result.rows[0];
        notification.content = sanitizeNotificationHtml(notification.content);
        
        // 获取附件
        const attachmentsRes = await db.query('SELECT * FROM notification_attachments WHERE notification_id = $1', [id]);
        notification.attachments = attachmentsRes.rows;

        res.json(notification);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

// 发布通知 (仅超管和维护员)
router.post('/', verifyToken, isSystemAdmin, (req, res, next) => {
    upload.array('files')(req, res, (err) => {
        if (err) {
            cleanupUploadedFiles(req.files || []);
            return res.status(400).json({ message: err.message });
        }
        next();
    });
}, async (req, res) => {
    const { title, content, is_top } = req.body;
    const files = req.files || [];
    const publisher_id = req.user.id;
    const publisher_name = req.user.real_name || req.user.username;
    const safeContent = sanitizeNotificationHtml(content);

    if (!title || !content || !String(safeContent).trim()) {
        cleanupUploadedFiles(files);
        return res.status(400).json({ message: '标题和内容不能为空' });
    }

    let client;
    let notificationId;
    try {
        client = await db.pool.connect();
        await client.query('BEGIN');

        const result = await client.query(
            'INSERT INTO notifications (title, content, publisher_id, publisher_name, is_top) VALUES ($1, $2, $3, $4, $5) RETURNING id',
            [title, safeContent, publisher_id, publisher_name, is_top === 'true']
        );
        notificationId = result.rows[0].id;

        // 保存附件
        for (const file of files) {
            let originalName = file.originalname;
            // 简单处理文件名编码问题
            if (!/[^\u0000-\u00ff]/.test(originalName)) {
                try {
                    const decodedName = Buffer.from(originalName, 'latin1').toString('utf8');
                    if (/[\u4e00-\u9fa5]/.test(decodedName)) {
                        originalName = decodedName;
                    }
                } catch (e) {}
            }

            await client.query(
                'INSERT INTO notification_attachments (notification_id, file_name, file_path) VALUES ($1, $2, $3)',
                [notificationId, originalName, file.filename]
            );
        }

        await client.query('COMMIT');
    } catch (err) {
        cleanupUploadedFiles(files);
        await client?.query('ROLLBACK');
        throw err;
    } finally {
        client?.release();
    }
    res.status(201).json({ message: '发布成功', id: notificationId });
});

// 删除通知 (仅超管和维护员)
router.delete('/:id', verifyToken, isSystemAdmin, async (req, res) => {
    const { id } = req.params;
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        // 保留附件路径，提交成功后清理文件
        const filesRes = await client.query('SELECT file_path FROM notification_attachments WHERE notification_id = $1', [id]);
        
        // 级联删除会自动删除 notification_attachments 表中的记录
        await client.query('DELETE FROM notifications WHERE id = $1', [id]);

        await client.query('COMMIT');
        removeStoredFiles(filesRes.rows);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    res.json({ message: '删除成功' });
});

// 下载附件
router.get('/attachments/:id/download', verifyToken, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await db.query('SELECT * FROM notification_attachments WHERE id = $1', [id]);
        if (result.rows.length === 0) return res.status(404).json({ message: '附件不存在' });
        
        const attachment = result.rows[0];
        const filePath = findFile(attachment.file_path);
        
        if (!filePath) return res.status(404).json({ message: '文件不存在' });

        const encodedFileName = encodeURIComponent(attachment.file_name);
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedFileName}`);
        res.sendFile(filePath);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '服务器错误' });
    }
});

module.exports = router;
