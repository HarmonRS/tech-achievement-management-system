const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const contentDisposition = require('content-disposition');
const { validateId } = require('../utils/validation');
const { getUploadRootDir, findFile, cleanupUploadedFiles, removeStoredFiles } = require('../utils/uploadPaths');
const {
    sanitizeZipSegment, uniqueZipEntry, escapeCsvCell, validateUploadedFiles,
    allowedExtensions, parseAchievementInput, processContributors
} = require('../utils/achievementHelpers');

const db = require('../db');
const logger = require('../utils/logger');
const { verifyToken, isAdmin, isSuperAdmin } = require('../middleware/auth');

router.param('id', validateId);
router.param('attachmentId', validateId);

// 各成果类型对应的详情表（新增类型时在此登记，避免动态拼接表名导致的查询失败）
const DETAIL_TABLE_BY_TYPE = {
    __proto__: null,
    paper: 'achievement_paper',
    project: 'achievement_project',
    award: 'achievement_award',
    standard: 'achievement_standard',
    monograph: 'achievement_monograph',
    report: 'achievement_report',
    plan: 'achievement_plan',
    patent: 'achievement_patent',
    transformation: 'achievement_transformation',
    software: 'achievement_software',
    forest_seed: 'achievement_forest_seed'
};

// 归属部门解析：无结构化完成人时（林木良种）回退为提交人所在部门，避免审批通过后普通用户不可见
const resolveAssignedDepartmentsWithFallback = async (client, contributors, ownerUserId, useFallback) => {
    const departments = await resolveAssignedDepartmentsFromContributors(client, contributors);
    if (departments.length > 0 || !useFallback || !ownerUserId) return departments;

    const ownerRes = await client.query('SELECT department FROM users WHERE id = $1', [ownerUserId]);
    const ownDept = ownerRes.rows.length > 0 ? String(ownerRes.rows[0].department || '').trim() : '';
    if (ownDept && ownDept !== '待定') return [ownDept];
    return departments;
};

const getLeaderDepartmentSet = async () => {
    try {
        const res = await db.query('SELECT name FROM dict_leader_departments');
        return new Set((res.rows || []).map((row) => row.name).filter(Boolean));
    } catch (err) {
        logger.warn(`Failed to load leader departments, fallback to no-filter: ${err.message}`);
        return new Set();
    }
};

const toOrderedDepartmentList = (assignedDepartments) => {
    const source = Array.isArray(assignedDepartments) ? assignedDepartments : [];
    const seen = new Set();
    const result = [];
    for (const item of source) {
        const dept = String(item || '').trim();
        if (!dept || seen.has(dept)) continue;
        seen.add(dept);
        result.push(dept);
    }
    return result;
};

const filterAssignedDepartments = (assignedDepartments, leaderDeptSet) => {
    const normalized = toOrderedDepartmentList(assignedDepartments);
    if (normalized.length === 0) return [];
    if (!leaderDeptSet || leaderDeptSet.size === 0) {
        return [normalized[0]];
    }

    for (const dept of normalized) {
        if (!leaderDeptSet.has(dept)) {
            return [dept];
        }
    }

    // 全部都是院领导部门时，回退首个部门，保证单归属
    return [normalized[0]];
};

const normalizeAchievementDepartments = (row, leaderDeptSet) => {
    if (!row || !Object.prototype.hasOwnProperty.call(row, 'assigned_departments')) {
        return row;
    }
    return {
        ...row,
        assigned_departments: filterAssignedDepartments(row.assigned_departments, leaderDeptSet)
    };
};

const resolveAssignedDepartmentsFromContributors = async (client, contributors = []) => {
    const list = Array.isArray(contributors) ? contributors : [];

    const orderedPhones = [];
    const seenPhone = new Set();
    const pushPhone = (phone) => {
        const value = String(phone || '').trim();
        if (!value || seenPhone.has(value)) return;
        seenPhone.add(value);
        orderedPhones.push(value);
    };

    // 优先主要完成人，再按排序后的其余完成人顺序回退
    list.forEach((c) => {
        if (c?.isMain) pushPhone(c?.phone);
    });
    list.forEach((c) => {
        if (!c?.isMain) pushPhone(c?.phone);
    });

    if (orderedPhones.length === 0) return [];

    const deptRes = await client.query(
        'SELECT username, department FROM users WHERE username = ANY($1) AND department IS NOT NULL AND department <> \'\'',
        [orderedPhones]
    );

    const phoneDeptMap = new Map();
    deptRes.rows.forEach((row) => {
        const phone = String(row.username || '').trim();
        const dept = String(row.department || '').trim();
        if (phone && dept && !phoneDeptMap.has(phone)) {
            phoneDeptMap.set(phone, dept);
        }
    });

    let leaderDeptSet = new Set();
    try {
        const leaderRes = await client.query('SELECT name FROM dict_leader_departments');
        leaderDeptSet = new Set((leaderRes.rows || []).map((row) => row.name).filter(Boolean));
    } catch (err) {
        logger.warn(`Failed to load leader departments while resolving contributor departments: ${err.message}`);
    }

    let leaderFallback = null;
    for (const phone of orderedPhones) {
        const dept = phoneDeptMap.get(phone);
        if (!dept) continue;
        if (!leaderDeptSet.has(dept)) {
            return [dept];
        }
        if (!leaderFallback) {
            leaderFallback = dept;
        }
    }

    // 全部都是院领导部门时，回退首个部门，保证“单归属部门”
    return leaderFallback ? [leaderFallback] : [];
};


// 上传文件名还原：部分客户端提交的中文名会被按 latin1 解析
const decodeOriginalName = (originalName) => {
    if (!/[^\u0000-\u00ff]/.test(originalName)) {
        try {
            const decodedName = Buffer.from(originalName, 'latin1').toString('utf8');
            if (/[\u4e00-\u9fa5]/.test(decodedName)) {
                return decodedName;
            }
        } catch (e) {
            logger.warn(`文件名校验失败: ${originalName}`);
        }
    }
    return originalName;
};

// 解析 JSON 数组字段（multipart 表单传来的是字符串）
const parseJsonArray = (value) => {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
};

// 附件 ID 列表：只保留正整数
const parseIdList = (value) => parseJsonArray(value)
    .filter(v => ['string', 'number'].includes(typeof v) && /^[1-9]\d*$/.test(v))
    .map(Number)
    .filter(v => v <= 2147483647);

// 查重：按成果类型取唯一性字段；重复检查一律排除已驳回记录，编辑时用 excludeId 排除自身
const buildDuplicateCheck = ({ type, name, achievement_date, details = {}, excludeId = null }) => {
    let sql = '';
    let params = [];

    if (type === 'patent' && details.patent_no) {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievement_patent d JOIN achievements a ON d.achievement_id = a.id JOIN users u ON a.user_id = u.id WHERE d.patent_no = $1';
        params = [details.patent_no];
    } else if (type === 'software' && details.reg_no) {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievement_software d JOIN achievements a ON d.achievement_id = a.id JOIN users u ON a.user_id = u.id WHERE d.reg_no = $1';
        params = [details.reg_no];
    } else if (type === 'standard' && details.standard_no) {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievement_standard d JOIN achievements a ON d.achievement_id = a.id JOIN users u ON a.user_id = u.id WHERE d.standard_no = $1';
        params = [details.standard_no];
    } else if (type === 'forest_seed' && details.cert_no) {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievement_forest_seed d JOIN achievements a ON d.achievement_id = a.id JOIN users u ON a.user_id = u.id WHERE d.cert_no = $1';
        params = [details.cert_no];
    } else if (type === 'paper' && details.doi) {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievement_paper d JOIN achievements a ON d.achievement_id = a.id JOIN users u ON a.user_id = u.id WHERE d.doi = $1';
        params = [details.doi];
    } else {
        sql = 'SELECT a.id, u.real_name, a.created_at FROM achievements a JOIN users u ON a.user_id = u.id WHERE a.name = $1 AND a.type = $2 AND a.achievement_date = $3';
        params = [name, type, achievement_date];
    }

    sql += " AND a.status != 'rejected'";
    if (Number.isInteger(excludeId)) {
        params.push(excludeId);
        sql += ` AND a.id != $${params.length}`;
    }

    return { sql, params };
};

// 审核历史表：随服务启动幂等创建，避免迁移脚本未执行时审核接口不可用
// 服务随开机启动时 PostgreSQL 可能尚未就绪，失败后按间隔重试
const ensureAuditHistoryTable = async (retries = 3) => {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            await db.query(`
                CREATE TABLE IF NOT EXISTS achievement_audit_history (
                    id SERIAL PRIMARY KEY,
                    achievement_id INTEGER NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
                    action VARCHAR(20) NOT NULL,
                    comment TEXT,
                    auditor_id INTEGER,
                    auditor_name VARCHAR(100),
                    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_audit_history_achievement ON achievement_audit_history(achievement_id);
            `);
            return;
        } catch (err) {
            logger.error(`审核历史表初始化失败（第 ${attempt} 次）: ${err.message}`);
            if (attempt < retries) {
                await new Promise(resolve => setTimeout(resolve, 5000));
            }
        }
    }
};
ensureAuditHistoryTable();

// 配置附件上传
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadRoot = getUploadRootDir();
        const date = new Date();
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const subDir = path.join(String(year), month);
        
        const fullPath = path.join(uploadRoot, subDir);

        if (!fs.existsSync(fullPath)) {
            fs.mkdirSync(fullPath, { recursive: true });
        }
        cb(null, fullPath);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});

const MAX_UPLOAD_FILE_SIZE = Number(process.env.UPLOAD_MAX_FILE_SIZE || 50 * 1024 * 1024);
const MAX_UPLOAD_FILES = Number(process.env.UPLOAD_MAX_FILES || 20);

const upload = multer({ 
    storage: storage,
    limits: {
        fileSize: MAX_UPLOAD_FILE_SIZE,
        files: MAX_UPLOAD_FILES
    },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowedExtensions.has(ext)) {
            cb(null, true);
        } else {
            cb(new Error(`Unsupported file type (${ext}).`));
        }
    }
});

// Both create and edit must validate the complete upload before opening a transaction.
const uploadAny = (req, res, next) => {
    upload.any()(req, res, async (err) => {
        if (err) {
            cleanupUploadedFiles(req.files);
            return res.status(400).json({ message: '附件类型、大小或数量不符合要求' });
        }
        try {
            req.achievementInput = parseAchievementInput(req.body);
        } catch {
            cleanupUploadedFiles(req.files);
            return res.status(400).json({ message: 'details 或 contributors 字段格式错误' });
        }
        try {
            await validateUploadedFiles(req.files);
        } catch (error) {
            logger.warn(`文件校验失败: ${error.message}`);
            return res.status(400).json({ message: '附件内容无效或与扩展名不匹配' });
        }
        next();
    });
};

router.post('/', verifyToken, uploadAny, async (req, res) => {
    const type = req.body?.type;
    if (typeof type !== 'string' || !Object.hasOwn(DETAIL_TABLE_BY_TYPE, type)) {
        cleanupUploadedFiles(req.files);
        return res.status(400).json({ message: '缺少或不支持的成果类型(type)' });
    }
    const { parsedDetails, parsedContributors, name, achievement_date, remarks } = req.achievementInput;

    if (type === 'report') {
        if ((parsedDetails.approver_id === undefined || parsedDetails.approver_id === null || parsedDetails.approver_id === '') && req.body?.approver_id) {
            const approverId = Number(req.body.approver_id);
            parsedDetails.approver_id = Number.isNaN(approverId) ? null : approverId;
        }
        if ((!parsedDetails.approver_name || parsedDetails.approver_name === '') && req.body?.approver_name) {
            parsedDetails.approver_name = req.body.approver_name;
        }
    }

    if (type === 'report' && !String(parsedDetails.approver_name || '').trim()) {
        cleanupUploadedFiles(req.files || []);
        return res.status(400).json({ message: '技术报告需选择签批院领导' });
    }

    if (type === 'monograph') {
        const publisher = String(parsedDetails.publisher || '').trim();
        const isbn = String(parsedDetails.isbn || '').trim();
        if (!publisher || !isbn) {
            cleanupUploadedFiles(req.files || []);
            return res.status(400).json({ message: '专著类成果需填写出版社和 ISBN' });
        }
    }

    // 论文的发表日期以 achievement_date 为准，同步写入旧的 publish_date 字段（详细表单与导出仍读取该字段）
    if (type === 'paper' && achievement_date) {
        parsedDetails.publish_date = achievement_date;
    }

    const contributorKeySet = new Set();
    for (const c of parsedContributors) {
        const name = String(c.name || '').trim();
        const phone = String(c.phone || '').trim();
        const contributorKey = `${name}\u0000${phone}`;
        if (name && phone && contributorKeySet.has(contributorKey)) {
            cleanupUploadedFiles(req.files || []);
            return res.status(400).json({ message: `完成人不能重复：${name} (${phone})` });
        }
        if (name && phone) contributorKeySet.add(contributorKey);
    }

    // 检查重复排名（仅针对支持排名的类型）
    if (!['project', 'transformation'].includes(type)) {
        const rankingSet = new Set();
        for (const c of parsedContributors) {
            if (c.ranking) {
                const r = parseInt(c.ranking);
                if (rankingSet.has(r)) {
                    cleanupUploadedFiles(req.files || []);
                    return res.status(400).json({ message: `Duplicate ranking: #${r}` });
                }
                rankingSet.add(r);
            }
        }
    }

    const userId = req.user.id;
    const files = req.files || [];

    let client;
    let committed = false;
    try {
        client = await db.pool.connect();
        await client.query('BEGIN');

        // 成果查重
        const { sql: duplicateCheckQuery, params: duplicateCheckParams } = buildDuplicateCheck({
            type,
            name,
            achievement_date,
            details: parsedDetails
        });

        if (duplicateCheckQuery) {
            const dupRes = await client.query(duplicateCheckQuery, duplicateCheckParams);
            if (dupRes.rows.length > 0) {
                const dup = dupRes.rows[0];
                await client.query('ROLLBACK');
                cleanupUploadedFiles(files);
                return res.status(409).json({ 
                    message: `Duplicate submission detected. Existing submitter: ${dup.real_name}, time: ${new Date(dup.created_at).toLocaleString()}.`
                });
            }
        }


        const processedContributors = processContributors(type, parsedContributors);
        const main_contributors_str = processedContributors.filter(c => c.isMain).map(c => c.name).join(' ');
        const all_contributors_str = processedContributors.map(c => c.name).join(' ');
        const contributor_phones_str = processedContributors.map(c => c.phone).join(' ');


        const assignedDepartments = await resolveAssignedDepartmentsWithFallback(client, processedContributors, userId, type === 'forest_seed');


        const baseRes = await client.query(
            'INSERT INTO achievements (user_id, type, name, main_contributors, all_contributors, contributor_phones, achievement_date, remarks, contributors, assigned_departments) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id',
            [userId, type, name, main_contributors_str, all_contributors_str, contributor_phones_str, achievement_date, remarks, JSON.stringify(processedContributors), assignedDepartments]
        );
        const achievementId = baseRes.rows[0].id;


        let detailQuery = '';
        let params = [];

        switch (type) {
            case 'paper':
                detailQuery = 'INSERT INTO achievement_paper (achievement_id, paper_type, first_unit, journal_name, publish_date, doi) VALUES ($1, $2, $3, $4, $5, $6)';
                params = [achievementId, parsedDetails.paper_type, parsedDetails.first_unit, parsedDetails.journal_name, parsedDetails.publish_date, parsedDetails.doi];
                break;
            case 'project':
                detailQuery = 'INSERT INTO achievement_project (achievement_id, project_category, source) VALUES ($1, $2, $3)';
                params = [achievementId, parsedDetails.project_category, parsedDetails.source];
                break;
            case 'award':
                detailQuery = 'INSERT INTO achievement_award (achievement_id, award_type, award_level, award_unit) VALUES ($1, $2, $3, $4)';
                params = [achievementId, parsedDetails.award_type, parsedDetails.award_level, parsedDetails.award_unit];
                break;
            case 'standard':
                detailQuery = 'INSERT INTO achievement_standard (achievement_id, standard_type, standard_no, implement_date) VALUES ($1, $2, $3, $4)';
                params = [achievementId, parsedDetails.standard_type, parsedDetails.standard_no, parsedDetails.implement_date];
                break;
            case 'monograph':
                detailQuery = 'INSERT INTO achievement_monograph (achievement_id, publisher, isbn) VALUES ($1, $2, $3)';
                params = [achievementId, parsedDetails.publisher, parsedDetails.isbn];
                break;
            case 'report':
                detailQuery = 'INSERT INTO achievement_report (achievement_id, report_type, recipient, approver_id, approver_name) VALUES ($1, $2, $3, $4, $5)';
                params = [achievementId, parsedDetails.report_type, parsedDetails.recipient, parsedDetails.approver_id, parsedDetails.approver_name];
                break;
            case 'plan':
                detailQuery = 'INSERT INTO achievement_plan (achievement_id) VALUES ($1)';
                params = [achievementId];
                break;
            case 'patent':
                detailQuery = 'INSERT INTO achievement_patent (achievement_id, patent_no, patent_type, assignee) VALUES ($1, $2, $3, $4)';
                params = [achievementId, parsedDetails.patent_no, parsedDetails.patent_type, parsedDetails.assignee];
                break;
            case 'transformation':
                detailQuery = 'INSERT INTO achievement_transformation (achievement_id, trans_method, trans_amount, project_category) VALUES ($1, $2, $3, $4)';
                params = [achievementId, parsedDetails.trans_method, parsedDetails.trans_amount, parsedDetails.project_category];
                break;
            case 'software':
                detailQuery = 'INSERT INTO achievement_software (achievement_id, reg_no, acquisition_method, scope, owner_unit) VALUES ($1, $2, $3, $4, $5)';
                params = [achievementId, parsedDetails.reg_no, parsedDetails.acquisition_method, parsedDetails.scope, parsedDetails.owner_unit];
                break;
            case 'forest_seed':
                detailQuery = 'INSERT INTO achievement_forest_seed (achievement_id, cert_no_abbr, cert_no, applicant, approve_type) VALUES ($1, $2, $3, $4, $5)';
                params = [
                    achievementId,
                    parsedDetails.cert_no_abbr,
                    parsedDetails.cert_no,
                    parsedDetails.applicant,
                    parsedDetails.approve_type
                ];
                break;
            default:
                throw new Error('Unknown achievement type');
        }

        await client.query(detailQuery, params);

        // 插入多个附件
        const uploadRootDir = getUploadRootDir();
        for (const file of files) {
            const originalName = decodeOriginalName(file.originalname);
            const relativePath = path.relative(uploadRootDir, file.path).split(path.sep).join('/');
            await client.query(
                'INSERT INTO achievement_attachments (achievement_id, file_name, file_path) VALUES ($1, $2, $3)',
                [achievementId, originalName, relativePath]
            );
        }

        await client.query('COMMIT');
        committed = true;

        const clientIp = req.ip || req.socket.remoteAddress;
        logger.info(`用户 ${req.user.username} 上传了新成果: ${name} (类型: ${type}, ID: ${achievementId}) (IP: ${clientIp})`);
        
        res.status(201).json({ message: '上传成功', id: achievementId });
    } catch (err) {
        if (committed) throw err;
        cleanupUploadedFiles(files);
        await client?.query('ROLLBACK');
        console.error(err);
        res.status(500).json({ message: 'Server error' });
    } finally {
        client?.release();
    }
});


const buildExportQuery = (params) => {
    const { type, status, keyword, startDate, endDate } = params;
    let query = `
        SELECT 
            a.id, a.type, a.name, a.status, a.created_at, a.updated_at,
            u.username as submitter_username, u.real_name as submitter_real_name,
            a.main_contributors, a.all_contributors, a.contributor_phones, a.assigned_departments, a.achievement_date, a.remarks,
            -- Paper
            ap.paper_type, ap.first_unit, ap.journal_name, ap.publish_date as paper_publish_date, ap.doi,
            -- Project
            apr.project_category as project_category, apr.source as project_source,
            -- Award
            aa.award_type, aa.award_level, aa.award_unit,
            -- Standard
            as_std.standard_type, as_std.standard_no, as_std.implement_date as standard_implement_date,
            -- Monograph
            am.publisher, am.isbn,
            -- Report
            ar.report_type, ar.recipient, ar.approver_name,
            -- Patent
            apat.patent_no, apat.patent_type, apat.assignee,
            -- Transformation
            at.trans_method, at.trans_amount, at.project_category as trans_project_category,
            -- Software
            asw.reg_no, asw.acquisition_method, asw.scope, asw.owner_unit,
            -- Forest Seed
            afs.cert_no_abbr, afs.cert_no, afs.applicant, afs.approve_type
        FROM achievements a
        JOIN users u ON a.user_id = u.id
        LEFT JOIN achievement_paper ap ON a.id = ap.achievement_id AND a.type = 'paper'
        LEFT JOIN achievement_project apr ON a.id = apr.achievement_id AND a.type = 'project'
        LEFT JOIN achievement_award aa ON a.id = aa.achievement_id AND a.type = 'award'
        LEFT JOIN achievement_standard as_std ON a.id = as_std.achievement_id AND a.type = 'standard'
        LEFT JOIN achievement_monograph am ON a.id = am.achievement_id AND a.type = 'monograph'
        LEFT JOIN achievement_report ar ON a.id = ar.achievement_id AND a.type = 'report'
        LEFT JOIN achievement_patent apat ON a.id = apat.achievement_id AND a.type = 'patent'
        LEFT JOIN achievement_transformation at ON a.id = at.achievement_id AND a.type = 'transformation'
        LEFT JOIN achievement_software asw ON a.id = asw.achievement_id AND a.type = 'software'
        LEFT JOIN achievement_forest_seed afs ON a.id = afs.achievement_id AND a.type = 'forest_seed'
        WHERE 1=1
    `;
    const sqlParams = [];

    if (type) {
        query += ' AND a.type = $' + (sqlParams.length + 1);
        sqlParams.push(type);
    }
    if (status) {
        query += ' AND a.status = $' + (sqlParams.length + 1);
        sqlParams.push(status);
    }
    if (keyword) {
        query += ` AND (a.name ILIKE $${sqlParams.length + 1} OR a.main_contributors ILIKE $${sqlParams.length + 1} OR a.all_contributors ILIKE $${sqlParams.length + 1} OR a.contributor_phones ILIKE $${sqlParams.length + 1})`;
        sqlParams.push(`%${keyword}%`);
    }
    if (startDate) {
        query += ` AND a.achievement_date >= $${sqlParams.length + 1}`;
        sqlParams.push(startDate);
    }
    if (endDate) {
        query += ` AND a.achievement_date <= $${sqlParams.length + 1}`;
        sqlParams.push(endDate);
    }

    return { query, sqlParams };
};


function buildCsv(rows) {
    const header = Object.keys(rows[0]).map(escapeCsvCell).join(',');
    const lines = rows.map(row => Object.values(row).map(escapeCsvCell).join(','));
    return '\uFEFF' + header + '\n' + lines.join('\n');
}

router.get('/export/csv', verifyToken, isSuperAdmin, async (req, res) => {
    try {
        const { query, sqlParams } = buildExportQuery(req.query);
        const result = await db.query(query, sqlParams);
        const leaderDeptSet = await getLeaderDepartmentSet();
        const rows = result.rows.map(row => normalizeAchievementDepartments(row, leaderDeptSet));
        if (!rows.length) return res.status(404).json({ message: '没有可导出的数据' });

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=achievements_export.csv');
        res.status(200).send(buildCsv(rows));
    } catch (err) {
        logger.error(err.stack || String(err));
        res.status(500).json({ message: '导出失败' });
    }
});

async function sendZip(res, filename, populate) {
    const archive = archiver('zip', { zlib: { level: 9 } });
    let failed = false;
    function fail(err) {
        if (failed) return;
        failed = true;
        logger.error(err.stack || String(err));
        archive.unpipe(res);
        archive.abort();
        if (res.headersSent || res.destroyed) return res.destroy();
        res.removeHeader('Content-Disposition');
        res.removeHeader('Content-Type');
        res.status(500).json({ message: '压缩失败' });
    }
    archive.on('error', fail);
    res.once('close', () => {
        if (!res.writableEnded) archive.abort();
    });
    try {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', contentDisposition(filename));
        archive.pipe(res);
        populate(archive);
        if (!failed) await archive.finalize();
    } catch (err) {
        fail(err);
    }
}

function appendAttachments(archive, rows, grouped = false) {
    const used = new Set();
    for (const row of rows) {
        const file = findFile(row.file_path);
        if (!file) continue;
        const directories = grouped ? [row.type, row.achievement_name] : [];
        archive.file(file, { name: uniqueZipEntry(used, row.file_name, directories) });
    }
}

router.get('/export/zip', verifyToken, isSuperAdmin, async (req, res) => {
    try {
        const { query, sqlParams } = buildExportQuery(req.query);
        const result = await db.query(query, sqlParams);
        const leaderDeptSet = await getLeaderDepartmentSet();
        const rows = result.rows.map(row => normalizeAchievementDepartments(row, leaderDeptSet));
        const attachments = rows.length ? await db.query(
            `SELECT aa.file_path, aa.file_name, a.name AS achievement_name, a.type
             FROM achievement_attachments aa JOIN achievements a ON aa.achievement_id = a.id
             WHERE aa.achievement_id = ANY($1)`, [rows.map(row => row.id)]
        ) : null;

        await sendZip(res, 'achievements_export.zip', archive => {
            if (!rows.length) {
                archive.append('No data matched current filters.', { name: 'readme.txt' });
                return;
            }
            archive.append(buildCsv(rows), { name: 'achievements_list.csv' });
            appendAttachments(archive, attachments.rows, true);
        });
    } catch (err) {
        logger.error(err.stack || String(err));
        if (!res.headersSent) res.status(500).json({ message: '压缩失败' });
        else res.destroy();
    }
});

// 7. 下载单个附件
router.get('/attachments/:id/download', verifyToken, async (req, res) => {
    const { id } = req.params;
    try {

        console.log('正在下载附件 ID:', id);
        const result = await db.query(
            'SELECT aa.file_name, aa.file_path, aa.achievement_id, a.user_id FROM achievement_attachments aa JOIN achievements a ON aa.achievement_id = a.id WHERE aa.id = $1',
            [id]
        );
        if (result.rows.length === 0) return res.status(404).json({ message: 'Attachment not found' });
        
        const attachment = result.rows[0];

        const isSystemAdmin = ['admin', 'super_admin'].includes(req.user.role);

        if (!isSystemAdmin) {

            const achRes = await db.query('SELECT status, contributors FROM achievements WHERE id = $1', [attachment.achievement_id]);
            const achievement = achRes.rows[0];


            if (attachment.user_id === req.user.id && ['pending', 'rejected'].includes(achievement.status)) {
                // 允许提交人下载
            } else {

                const userPhone = req.user.username;
                const isContributor = achievement.contributors && Array.isArray(achievement.contributors) && achievement.contributors.some(c => c?.phone === userPhone);
                

                if (!isContributor) return res.status(403).json({ message: '无权访问' });
            }
        }

        const filePath = findFile(attachment.file_path);
        if (!filePath) return res.status(404).json({ message: 'File not found' });

        const encodedFileName = encodeURIComponent(attachment.file_name);
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedFileName}`);
        res.sendFile(filePath, (err) => {
            if (err && !res.headersSent) res.status(500).json({ message: '下载失败' });
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Server error' });
    }
});


router.get('/', verifyToken, async (req, res) => {
    const { type, status, keyword, startDate, endDate, scope, department } = req.query;
    // 列表只返回标记。按类型检查对应详情，避免逐行查询或漏掉历史多部门中的待定项。
    let query = `
        SELECT a.*, u.username, u.real_name AS submitter_name,
            (COALESCE('待定' = ANY(a.assigned_departments), false) OR
             CASE a.type
                WHEN 'paper' THEN EXISTS (SELECT 1 FROM achievement_paper d WHERE d.achievement_id = a.id AND '待定' IN (d.paper_type, d.first_unit))
                WHEN 'project' THEN EXISTS (SELECT 1 FROM achievement_project d WHERE d.achievement_id = a.id AND '待定' IN (d.project_category, d.source))
                WHEN 'award' THEN EXISTS (SELECT 1 FROM achievement_award d WHERE d.achievement_id = a.id AND '待定' IN (d.award_type, d.award_level, d.award_unit))
                WHEN 'standard' THEN EXISTS (SELECT 1 FROM achievement_standard d WHERE d.achievement_id = a.id AND d.standard_type = '待定')
                WHEN 'monograph' THEN EXISTS (SELECT 1 FROM achievement_monograph d WHERE d.achievement_id = a.id AND d.publisher = '待定')
                WHEN 'transformation' THEN EXISTS (SELECT 1 FROM achievement_transformation d WHERE d.achievement_id = a.id AND d.project_category = '待定')
                WHEN 'software' THEN EXISTS (SELECT 1 FROM achievement_software d WHERE d.achievement_id = a.id AND d.owner_unit = '待定')
                WHEN 'forest_seed' THEN EXISTS (SELECT 1 FROM achievement_forest_seed d WHERE d.achievement_id = a.id AND d.cert_no_abbr = '待定')
                ELSE false
             END) AS has_data_issue
        FROM achievements a JOIN users u ON a.user_id = u.id WHERE 1=1`;
    const params = [];

    const userDept = req.user.department;
    let deptPhones = [];
    const contributorJsonParam = JSON.stringify([{ phone: req.user.username }]);

    if (scope === 'my') {
        // 我的成果


        query += ` AND ((a.contributors @> $${params.length + 1}) OR (a.user_id = $${params.length + 2} AND a.status IN ('pending', 'rejected')))`;
        params.push(contributorJsonParam);
        params.push(req.user.id);
    } else {
        // 成果公示
        if (req.user.role === 'maintainer') {

            return res.status(403).json({ message: '无权访问' });
        } else if (req.user.role === 'admin' || req.user.role === 'super_admin') {
            // 管理员可查看全部成果

        } else if (req.user.role === 'senior_user') {


            query += ` AND (a.status = 'approved' OR (a.contributors @> $${params.length + 1}) OR (a.user_id = $${params.length + 2} AND a.status IN ('pending', 'rejected')))`;
            params.push(contributorJsonParam);
            params.push(req.user.id);
        } else if (req.user.role === 'intermediate_user') {

            if (userDept) {
                const deptUsersRes = await db.query('SELECT username FROM users WHERE department = $1', [userDept]);
                deptPhones = deptUsersRes.rows.map(u => u.username);
            }

            // 本人参与的成果
            const relatedCondition = `(a.contributors @> $${params.length + 1})`;
            params.push(contributorJsonParam);


            const myPendingCondition = `(a.user_id = $${params.length + 1} AND a.status IN ('pending', 'rejected'))`;
            params.push(req.user.id);


            let deptExtendedCondition = 'FALSE';
            if (userDept && deptPhones.length > 0) {
                deptExtendedCondition = `(
                    a.status = 'approved' AND (
                        $${params.length + 1} = ANY(a.assigned_departments)
                        OR
                        EXISTS (
                            SELECT 1 
                            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.contributors) = 'array'
                                THEN a.contributors ELSE '[]'::jsonb END) c
                            WHERE c->>'phone' = ANY($${params.length + 2})
                        )
                    )
                )`;
                params.push(userDept);
                params.push(deptPhones);
            }

            query += ` AND (${relatedCondition} OR ${myPendingCondition} OR ${deptExtendedCondition})`;
        } else {

            // 本人参与的成果
            const relatedCondition = `(a.contributors @> $${params.length + 1})`;
            params.push(contributorJsonParam);
            

            let deptCondition = 'FALSE';
            if (userDept) {
                deptCondition = `(a.status = 'approved' AND $${params.length + 1} = ANY(a.assigned_departments))`;
                params.push(userDept);
            }


            const myPendingCondition = `(a.user_id = $${params.length + 1} AND a.status IN ('pending', 'rejected'))`;
            params.push(req.user.id);
            
            query += ` AND (${relatedCondition} OR ${deptCondition} OR ${myPendingCondition})`;
        }
    }
    if (type) {
        query += ' AND a.type = $' + (params.length + 1);
        params.push(type);
    }
    if (status) {
        query += ' AND a.status = $' + (params.length + 1);
        params.push(status);
    }
    if (keyword) {
        query += ` AND (a.name ILIKE $${params.length + 1} OR a.main_contributors ILIKE $${params.length + 1} OR a.all_contributors ILIKE $${params.length + 1} OR a.contributor_phones ILIKE $${params.length + 1})`;
        params.push(`%${keyword}%`);
    }
    if (startDate) {
        query += ` AND a.achievement_date >= $${params.length + 1}`;
        params.push(startDate);
    }
    if (endDate) {
        query += ` AND a.achievement_date <= $${params.length + 1}`;
        params.push(endDate);
    }
    if (department) {
        query += ` AND $${params.length + 1} = ANY(a.assigned_departments)`;
        params.push(department);
    }


    query += ' ORDER BY a.achievement_date DESC, a.created_at DESC';

    try {
        const result = await db.query(query, params);
        const leaderDeptSet = await getLeaderDepartmentSet();
        
        let rows = result.rows.map(row => normalizeAchievementDepartments(row, leaderDeptSet));

        const getOwnerDepartment = (row) => {
            const depts = Array.isArray(row?.assigned_departments) ? row.assigned_departments : [];
            return String(depts[0] || '').trim();
        };
        const isRelatedToMe = (row) => {
            const myPhone = String(req.user.username || '').trim();
            if (!myPhone || !Array.isArray(row?.contributors)) return false;
            return row.contributors.some((c) => String(c?.phone || '').trim() === myPhone);
        };
        const isMyPending = (row) => {
            return Number(row?.user_id) === Number(req.user.id) && ['pending', 'rejected'].includes(row?.status);
        };

        // 部门筛选统一按“单归属部门”口径，不按历史多部门数组匹配
        if (department) {
            const targetDept = String(department || '').trim();
            rows = rows.filter((row) => getOwnerDepartment(row) === targetDept);
        }

        // 对历史多部门数据做二次收敛，避免 ANY(a.assigned_departments) 带来的越权/误入
        if (scope !== 'my') {
            if (req.user.role === 'user') {
                rows = rows.filter((row) => {
                    if (isRelatedToMe(row) || isMyPending(row)) return true;
                    return row.status === 'approved' && !!userDept && getOwnerDepartment(row) === userDept;
                });
            } else if (req.user.role === 'intermediate_user') {
                const deptPhoneSet = new Set((deptPhones || []).map((p) => String(p || '').trim()).filter(Boolean));
                rows = rows.filter((row) => {
                    if (isRelatedToMe(row) || isMyPending(row)) return true;
                    if (row.status !== 'approved') return false;
                    if (userDept && getOwnerDepartment(row) === userDept) return true;
                    if (deptPhoneSet.size === 0 || !Array.isArray(row?.contributors)) return false;
                    return row.contributors.some((c) => deptPhoneSet.has(String(c?.phone || '').trim()));
                });
            }
        }

        res.json(rows);
    } catch (err) {
        res.status(500).json({ message: 'Server error' });
    }
});

router.get('/validate', verifyToken, async (req, res) => {
    // 权限检查
    if (req.user.role !== 'super_admin') {
        return res.status(403).json({ message: '无权访问' });
    }

    try {

        const achievementsRes = await db.query(`
            SELECT 
                a.id, a.name, a.type, a.contributors, a.assigned_departments, 
                u.username as submitter_username, u.real_name as submitter_name,
                -- Paper
                ap.paper_type, ap.first_unit,
                -- Project
                apr.project_category,
                -- Award
                aa.award_type, aa.award_level, aa.award_unit,
                -- Standard
                as_std.standard_type,
                -- Transformation
                at.project_category as trans_project_category,
                -- Software
                asw.owner_unit,
                -- Forest Seed
                afs.cert_no_abbr as forest_seed_cert_no_abbr, afs.cert_no as forest_seed_cert_no
            FROM achievements a 
            JOIN users u ON a.user_id = u.id
            LEFT JOIN achievement_paper ap ON a.id = ap.achievement_id AND a.type = 'paper'
            LEFT JOIN achievement_project apr ON a.id = apr.achievement_id AND a.type = 'project'
            LEFT JOIN achievement_award aa ON a.id = aa.achievement_id AND a.type = 'award'
            LEFT JOIN achievement_standard as_std ON a.id = as_std.achievement_id AND a.type = 'standard'
            LEFT JOIN achievement_transformation at ON a.id = at.achievement_id AND a.type = 'transformation'
            LEFT JOIN achievement_software asw ON a.id = asw.achievement_id AND a.type = 'software'
            LEFT JOIN achievement_forest_seed afs ON a.id = afs.achievement_id AND a.type = 'forest_seed'
        `);
        const achievements = achievementsRes.rows;


        const usersRes = await db.query('SELECT username, real_name, dept_status FROM users');
        const userMap = new Map(); // username -> { real_name, dept_status }
        usersRes.rows.forEach(u => userMap.set(u.username, { real_name: u.real_name, dept_status: u.dept_status }));

        // 获取部门列表
        const deptsRes = await db.query('SELECT name FROM departments');
        const deptSet = new Set(deptsRes.rows.map(d => d.name));

        // 获取字典列表
        const dicts = {
            orgs: new Set((await db.query('SELECT name FROM dict_organizations')).rows.map(r => r.name)),
            awardTypes: new Set((await db.query('SELECT name FROM dict_award_types')).rows.map(r => r.name)),
            awardLevels: new Set((await db.query('SELECT name FROM dict_award_levels')).rows.map(r => r.name)),
            paperTypes: new Set((await db.query('SELECT name FROM dict_paper_types')).rows.map(r => r.name)),
            standardTypes: new Set((await db.query('SELECT name FROM dict_standard_types')).rows.map(r => r.name)),
            projectCats: new Set((await db.query('SELECT name FROM dict_project_categories')).rows.map(r => r.name)),
            forestSeedAbbrs: new Set((await db.query('SELECT name FROM dict_forest_seed_abbrs')).rows.map(r => r.name)),
        };

        const validationResults = [];

        for (const ach of achievements) {
            const errors = [];
            const contributors = Array.isArray(ach.contributors) ? ach.contributors : [];
            const assignedDepts = Array.isArray(ach.assigned_departments) ? ach.assigned_departments : [];


            for (const c of contributors) {
                if (c?.phone) {
                    const userInfo = userMap.get(c.phone);
                    if (!userInfo) {
                        errors.push(`完成人 ${c.name}(${c.phone}) 在用户表中不存在`);
                    } else if (userInfo.dept_status === 'pending') {
                        errors.push(`完成人 ${c.name}(${c.phone}) 的部门状态为待定，请核实`);
                    }
                }
            }

            // 4.2 校验部门
            for (const dept of assignedDepts) {
                if (!deptSet.has(dept)) {
                    errors.push(`归属部门 '${dept}' 在部门表中不存在`);
                }
            }

            // 4.3 校验字典字段
            switch (ach.type) {
                case 'paper':
                    if (ach.paper_type && !dicts.paperTypes.has(ach.paper_type)) errors.push(`paper_type '${ach.paper_type}' not found in dictionary`);
                    if (ach.first_unit && !dicts.orgs.has(ach.first_unit)) errors.push(`first_unit '${ach.first_unit}' not found in organization dictionary`);
                    break;
                case 'project':
                    if (ach.project_category && !dicts.projectCats.has(ach.project_category)) errors.push(`project_category '${ach.project_category}' not found in dictionary`);
                    break;
                case 'award':
                    if (ach.award_type && !dicts.awardTypes.has(ach.award_type)) errors.push(`award_type '${ach.award_type}' not found in dictionary`);
                    if (ach.award_level && !dicts.awardLevels.has(ach.award_level)) errors.push(`award_level '${ach.award_level}' not found in dictionary`);
                    if (ach.award_unit && !dicts.orgs.has(ach.award_unit)) errors.push(`award_unit '${ach.award_unit}' not found in organization dictionary`);
                    break;
                case 'standard':
                    if (ach.standard_type && !dicts.standardTypes.has(ach.standard_type)) errors.push(`standard_type '${ach.standard_type}' not found in dictionary`);
                    break;
                case 'transformation':
                    if (ach.trans_project_category && !dicts.projectCats.has(ach.trans_project_category)) errors.push(`trans_project_category '${ach.trans_project_category}' not found in dictionary`);
                    break;
                case 'software':
                    if (ach.owner_unit && !dicts.orgs.has(ach.owner_unit)) errors.push(`owner_unit '${ach.owner_unit}' not found in organization dictionary`);
                    break;
                case 'forest_seed':
                    if (ach.forest_seed_cert_no_abbr && !dicts.forestSeedAbbrs.has(ach.forest_seed_cert_no_abbr)) errors.push(`cert_no_abbr '${ach.forest_seed_cert_no_abbr}' not found in dictionary`);
                    break;
            }

            if (errors.length > 0) {
                validationResults.push({
                    id: ach.id,
                    name: ach.name,
                    type: ach.type,
                    submitter: ach.submitter_name || ach.submitter_username,
                    errors: errors
                });
            }
        }

        res.json(validationResults);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: '校验失败' });
    }
});


router.get('/:id', verifyToken, async (req, res) => {
    const { id } = req.params;
    try {
        const baseRes = await db.query('SELECT * FROM achievements WHERE id = $1', [id]);
        if (baseRes.rows.length === 0) return res.status(404).json({ message: '未找到该成果' });
        
        const achievement = baseRes.rows[0];
        const leaderDeptSet = await getLeaderDepartmentSet();
        const normalizedAchievement = normalizeAchievementDepartments(achievement, leaderDeptSet);

        const { role, department, username } = req.user;
        const contributors = Array.isArray(achievement.contributors) ? achievement.contributors : [];
        const phones = contributors.map(c => String(c?.phone || '').trim()).filter(Boolean);
        let canView = ['admin', 'super_admin'].includes(role) || phones.includes(username) ||
            (achievement.user_id === req.user.id && ['pending', 'rejected'].includes(achievement.status));

        if (!canView && achievement.status === 'approved') {
            canView = role === 'senior_user';
            if (department && ['user', 'intermediate_user'].includes(role)) {
                canView = normalizedAchievement.assigned_departments?.includes(department);
                if (!canView && role === 'intermediate_user' && phones.length) {
                    const match = await db.query(
                        'SELECT 1 FROM users WHERE department = $1 AND username = ANY($2) LIMIT 1',
                        [department, phones]
                    );
                    canView = match.rows.length > 0;
                }
            }
        }
        if (!canView) return res.status(403).json({ message: '无权访问' });

        // 详情表按白名单映射取，未知类型返回空详情而不是查询出错
        const detailTable = DETAIL_TABLE_BY_TYPE[achievement.type];
        let details = null;
        if (detailTable) {
            const detailRes = await db.query(`SELECT * FROM ${detailTable} WHERE achievement_id = $1`, [id]);
            details = detailRes.rows[0] || null;
        }
        // 历史论文的 publish_date 为空时，用 achievement_date 兜底，避免详细表单显示“无”
        if (achievement.type === 'paper' && details && !details.publish_date && achievement.achievement_date) {
            details.publish_date = achievement.achievement_date;
        }
        const attachmentsRes = await db.query('SELECT * FROM achievement_attachments WHERE achievement_id = $1', [id]);

        // 审核记录：保存每一次驳回/通过/重新提交，便于提交人看到历次意见
        let auditHistory = [];
        try {
            const historyRes = await db.query(
                'SELECT id, action, comment, auditor_name, created_at FROM achievement_audit_history WHERE achievement_id = $1 ORDER BY created_at ASC, id ASC',
                [id]
            );
            auditHistory = historyRes.rows;
        } catch (e) {
            auditHistory = [];
        }

        res.json({ ...normalizedAchievement, details, attachments: attachmentsRes.rows, audit_history: auditHistory });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Server error' });
    }
});


router.post('/audit/:id', verifyToken, isAdmin, async (req, res) => {
    const { id } = req.params;
    const { status, audit_comment } = req.body || {};
    if (!['approved', 'rejected'].includes(status)) {
        return res.status(400).json({ message: '无效的审核状态' });
    }

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        const check = await client.query(
            'SELECT user_id, status, contributor_phones FROM achievements WHERE id = $1 FOR UPDATE', [id]
        );
        const achievement = check.rows[0];
        if (!achievement) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: '未找到该成果' });
        }
        if (achievement.status !== 'pending') {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: '仅待审核成果可以审核' });
        }
        const phones = String(achievement.contributor_phones || '').split(/[\s,，;；]+/);
        if (achievement.user_id === req.user.id || phones.includes(req.user.username)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ message: '不能审核本人提交或参与的成果' });
        }

        await client.query(
            'UPDATE achievements SET status = $1, audit_comment = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
            [status, audit_comment, id]
        );


        // 驳回时保留原附件：提交人可在原附件基础上修改并重新提交，无需重新上传
        await client.query(
            'INSERT INTO achievement_audit_history (achievement_id, action, comment, auditor_id, auditor_name) VALUES ($1, $2, $3, $4, $5)',
            [id, status, audit_comment || '', req.user.id, req.user.real_name || req.user.username]
        );

        await client.query('COMMIT');
        
        const clientIp = req.ip || req.socket.remoteAddress;
        logger.info(`管理员 ${req.user.username} 审核了成果 ID ${id}: 状态变更为 ${status} (IP: ${clientIp})`);
        
        res.json({ message: status === 'rejected' ? '已驳回，原附件已保留，提交人可修改后重新提交审核' : '审核通过' });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error(err);
        res.status(500).json({ message: 'Server error' });
    } finally {
        client.release();
    }
});


router.put('/:id', verifyToken, uploadAny, async (req, res) => {
    const { id } = req.params;
    const { parsedDetails, parsedContributors, name, achievement_date, remarks } = req.achievementInput;
    const files = req.files || [];
    const removedAttachmentIds = parseIdList(req.body?.removed_attachment_ids);

    const contributorKeySet = new Set();
    for (const c of parsedContributors) {
        const contributorName = String(c.name || '').trim();
        const phone = String(c.phone || '').trim();
        const contributorKey = `${contributorName}\u0000${phone}`;
        if (contributorName && phone && contributorKeySet.has(contributorKey)) {
            cleanupUploadedFiles(files);
            return res.status(400).json({ message: `完成人不能重复：${contributorName} (${phone})` });
        }
        if (contributorName && phone) contributorKeySet.add(contributorKey);
    }

    let client;
    let committed = false;
    try {
        client = await db.pool.connect();
        await client.query('BEGIN');

        const baseRes = await client.query('SELECT type, user_id, status FROM achievements WHERE id = $1 FOR UPDATE', [id]);
        if (baseRes.rows.length === 0) {
            await client.query('ROLLBACK');
            cleanupUploadedFiles(files);
            return res.status(404).json({ message: '未找到该成果' });
        }
        
        const achievement = baseRes.rows[0];
        // 检查重复排名
        if (!['project', 'transformation'].includes(achievement.type)) {
            const rankingSet = new Set();
            for (const c of parsedContributors) {
                if (c.ranking) {
                    const r = parseInt(c.ranking);
                    if (rankingSet.has(r)) {
                        await client.query('ROLLBACK');
                        cleanupUploadedFiles(files);
                        return res.status(400).json({ message: `Duplicate ranking: #${r}` });
                    }
                    rankingSet.add(r);
                }
            }
        }        

        let canEdit = false;
        if (req.user.role === 'super_admin') {
            canEdit = true;
        } else if (achievement.user_id === req.user.id && ['pending', 'rejected'].includes(achievement.status)) {
            canEdit = true;
        }

        if (!canEdit) {
            await client.query('ROLLBACK');
            cleanupUploadedFiles(files);
            return res.status(403).json({ message: '无权修改（仅超级管理员，或成果提交人在待审核/已驳回状态下可修改）' });
        }

        // 编辑时同样查重，排除自身，避免自己的记录与自己冲突
        const numericId = Number(id);
        const duplicate = buildDuplicateCheck({
            type: achievement.type,
            name,
            achievement_date,
            details: parsedDetails,
            excludeId: Number.isInteger(numericId) ? numericId : null
        });
        const dupRes = await client.query(duplicate.sql, duplicate.params);
        if (dupRes.rows.length > 0) {
            const dup = dupRes.rows[0];
            await client.query('ROLLBACK');
            cleanupUploadedFiles(files);
            return res.status(409).json({
                message: `查重未通过：已存在相同编号的成果（提交人：${dup.real_name}，提交时间：${new Date(dup.created_at).toLocaleString()}）`
            });
        }

        const type = achievement.type;

        if (type === 'report') {
            // 旧版前端或未传该字段的请求：保留原签批院领导，避免编辑其他内容时被清空
            if (!String(parsedDetails.approver_name || '').trim()) {
                const curApproverRes = await client.query(
                    'SELECT approver_id, approver_name FROM achievement_report WHERE achievement_id = $1',
                    [id]
                );
                const curApprover = curApproverRes.rows[0] || {};
                if (curApprover.approver_name) {
                    parsedDetails.approver_name = curApprover.approver_name;
                    parsedDetails.approver_id = curApprover.approver_id;
                }
            }
            if (!String(parsedDetails.approver_name || '').trim()) {
                await client.query('ROLLBACK');
                cleanupUploadedFiles(files);
                return res.status(400).json({ message: '技术报告需选择签批院领导' });
            }
        }

        if (type === 'monograph') {
            const publisher = String(parsedDetails.publisher || '').trim();
            const isbn = String(parsedDetails.isbn || '').trim();
            if (!publisher || !isbn) {
                await client.query('ROLLBACK');
                cleanupUploadedFiles(files);
                return res.status(400).json({ message: '专著类成果需填写出版社和 ISBN' });
            }
        }

        if (type === 'paper' && achievement_date) {
            parsedDetails.publish_date = achievement_date;
        }

        let updateQuery = '';
        let params = [];

        switch (type) {
            case 'paper':
                updateQuery = 'UPDATE achievement_paper SET paper_type=$2, first_unit=$3, journal_name=$4, publish_date=$5, doi=$6 WHERE achievement_id=$1';
                params = [id, parsedDetails.paper_type, parsedDetails.first_unit, parsedDetails.journal_name, parsedDetails.publish_date, parsedDetails.doi];
                break;
            case 'project':
                updateQuery = 'UPDATE achievement_project SET project_category=$2, source=$3 WHERE achievement_id=$1';
                params = [id, parsedDetails.project_category, parsedDetails.source];
                break;
            case 'award':
                updateQuery = 'UPDATE achievement_award SET award_type=$2, award_level=$3, award_unit=$4 WHERE achievement_id=$1';
                params = [id, parsedDetails.award_type, parsedDetails.award_level, parsedDetails.award_unit];
                break;
            case 'standard':
                updateQuery = 'UPDATE achievement_standard SET standard_type=$2, standard_no=$3, implement_date=$4 WHERE achievement_id=$1';
                params = [id, parsedDetails.standard_type, parsedDetails.standard_no, parsedDetails.implement_date];
                break;
            case 'monograph':
                updateQuery = 'UPDATE achievement_monograph SET publisher=$2, isbn=$3 WHERE achievement_id=$1';
                params = [id, parsedDetails.publisher, parsedDetails.isbn];
                break;
            case 'report':
                updateQuery = 'UPDATE achievement_report SET report_type=$2, recipient=$3, approver_id=$4, approver_name=$5 WHERE achievement_id=$1';
                params = [id, parsedDetails.report_type, parsedDetails.recipient, parsedDetails.approver_id, parsedDetails.approver_name];
                break;
            case 'plan':
                updateQuery = 'SELECT 1'; // 规划表目前没有额外字段需要更新
                params = [];
                break;
            case 'patent':
                updateQuery = 'UPDATE achievement_patent SET patent_no=$2, patent_type=$3, assignee=$4 WHERE achievement_id=$1';
                params = [id, parsedDetails.patent_no, parsedDetails.patent_type, parsedDetails.assignee];
                break;
            case 'transformation':
                updateQuery = 'UPDATE achievement_transformation SET trans_method=$2, trans_amount=$3, project_category=$4 WHERE achievement_id=$1';
                params = [id, parsedDetails.trans_method, parsedDetails.trans_amount, parsedDetails.project_category];
                break;
            case 'software':
                updateQuery = 'UPDATE achievement_software SET reg_no=$2, acquisition_method=$3, scope=$4, owner_unit=$5 WHERE achievement_id=$1';
                params = [id, parsedDetails.reg_no, parsedDetails.acquisition_method, parsedDetails.scope, parsedDetails.owner_unit];
                break;
            case 'forest_seed':
                updateQuery = 'UPDATE achievement_forest_seed SET cert_no_abbr=$2, cert_no=$3, applicant=$4, approve_type=$5 WHERE achievement_id=$1';
                params = [id, parsedDetails.cert_no_abbr, parsedDetails.cert_no, parsedDetails.applicant, parsedDetails.approve_type];
                break;
            default:
                throw new Error('Unknown achievement type');
        }


        const processedContributors = processContributors(type, parsedContributors);
        const main_contributors_str = processedContributors.filter(c => c.isMain).map(c => c.name).join(' ');
        const all_contributors_str = processedContributors.map(c => c.name).join(' ');
        const contributor_phones_str = processedContributors.map(c => c.phone).join(' ');


        const assignedDepartments = await resolveAssignedDepartmentsWithFallback(client, processedContributors, achievement.user_id, type === 'forest_seed');

        await client.query(updateQuery, params);
        await client.query(
            'UPDATE achievements SET name=$2, main_contributors=$3, all_contributors=$4, contributor_phones=$5, achievement_date=$6, remarks=$7, contributors=$8, assigned_departments=$9, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
            [id, name, main_contributors_str, all_contributors_str, contributor_phones_str, achievement_date, remarks, JSON.stringify(processedContributors), assignedDepartments]
        );

        // 附件：先删记录，文件路径先攒起来，等事务提交后再删文件
        // 这样即使后面回滚，也不会出现“库里有记录、磁盘上文件已经没了”的脏状态
        let filesToRemove = [];
        if (removedAttachmentIds.length > 0) {
            const removedRes = await client.query(
                'DELETE FROM achievement_attachments WHERE achievement_id = $1 AND id = ANY($2::int[]) RETURNING file_path',
                [id, removedAttachmentIds]
            );
            filesToRemove = removedRes.rows;
        }

        const uploadRootDir = getUploadRootDir();
        for (const file of files) {
            const originalName = decodeOriginalName(file.originalname);
            const relativePath = path.relative(uploadRootDir, file.path).split(path.sep).join('/');
            await client.query(
                'INSERT INTO achievement_attachments (achievement_id, file_name, file_path) VALUES ($1, $2, $3)',
                [id, originalName, relativePath]
            );
        }

        // 被驳回的成果修改后重新进入待审核，并留下一条重新提交记录
        const resubmitted = achievement.status === 'rejected';
        if (resubmitted) {
            await client.query(
                "UPDATE achievements SET status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                [id]
            );
            await client.query(
                'INSERT INTO achievement_audit_history (achievement_id, action, comment, auditor_id, auditor_name) VALUES ($1, $2, $3, $4, $5)',
                [id, 'resubmitted', '', req.user.id, req.user.real_name || req.user.username]
            );
        }

        await client.query('COMMIT');
        committed = true;

        removeStoredFiles(filesToRemove);

        const clientIp = req.ip || req.socket.remoteAddress;
        logger.info(`用户 ${req.user.username} 修改了成果 ID ${id}${resubmitted ? '（已驳回，修改后重新提交审核）' : ''} (IP: ${clientIp})`);

        res.json({
            message: resubmitted ? '已修改并重新提交审核' : '修改成功',
            status: resubmitted ? 'pending' : achievement.status
        });
    } catch (err) {
        if (committed) throw err;
        cleanupUploadedFiles(files);
        await client?.query('ROLLBACK');
        console.error(err);
        res.status(500).json({ message: 'Server error' });
    } finally {
        client?.release();
    }
});


// 附件和整项删除均先锁定成果，提交成功后才清理磁盘文件。
async function deleteAchievementOrAttachment(req, res) {
    const { id, attachmentId } = req.params;
    const client = await db.pool.connect();
    let files;
    try {
        await client.query('BEGIN');
        const result = await client.query('SELECT user_id, status FROM achievements WHERE id = $1 FOR UPDATE', [id]);
        const achievement = result.rows[0];
        if (!achievement) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: '未找到该成果' });
        }
        const isEditableOwner = achievement.user_id === req.user.id && ['pending', 'rejected'].includes(achievement.status);
        if (req.user.role !== 'super_admin' && !isEditableOwner) {
            await client.query('ROLLBACK');
            return res.status(403).json({ message: '无权删除（仅超级管理员，或成果提交人在待审核/已驳回状态下可删除）' });
        }

        if (attachmentId) {
            files = await client.query(
                'DELETE FROM achievement_attachments WHERE id = $1 AND achievement_id = $2 RETURNING file_path',
                [attachmentId, id]
            );
            if (!files.rows.length) {
                await client.query('ROLLBACK');
                return res.status(404).json({ message: '未找到该附件' });
            }
        } else {
            files = await client.query('SELECT file_path FROM achievement_attachments WHERE achievement_id = $1', [id]);
            await client.query('DELETE FROM achievements WHERE id = $1', [id]);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    removeStoredFiles(files.rows);
    const target = attachmentId ? `成果 ID ${id} 的附件 ${attachmentId}` : `成果 ID ${id}`;
    logger.info(`用户 ${req.user.username} 删除了${target} (IP: ${req.ip})`);
    res.json({ message: attachmentId ? '附件已删除' : '删除成功，相关文件已清理' });
}

router.delete('/:id/attachments/:attachmentId', verifyToken, deleteAchievementOrAttachment);
router.delete('/:id', verifyToken, deleteAchievementOrAttachment);

router.get('/:id/attachments/zip', verifyToken, async (req, res) => {
    const { id } = req.params;
    try {
        const baseRes = await db.query('SELECT user_id, name, contributors, status FROM achievements WHERE id = $1', [id]);
        if (baseRes.rows.length === 0) return res.status(404).json({ message: '未找到该成果' });
        
        const achievement = baseRes.rows[0];

        const isSystemAdmin = ['admin', 'super_admin'].includes(req.user.role);

        if (!isSystemAdmin) {

            if (achievement.user_id === req.user.id && ['pending', 'rejected'].includes(achievement.status)) {
                // 允许提交人下载
            } else {

                const userPhone = req.user.username;
                const isContributor = achievement.contributors && Array.isArray(achievement.contributors) && achievement.contributors.some(c => c?.phone === userPhone);
                
                if (!isContributor) {
                    return res.status(403).json({ message: '无权访问' });
                }
            }
        }

        const attachmentsRes = await db.query('SELECT * FROM achievement_attachments WHERE achievement_id = $1', [id]);
        if (attachmentsRes.rows.length === 0) return res.status(404).json({ message: 'No attachments found for this achievement' });

        const zipName = '成果附件_' + sanitizeZipSegment(achievement.name || id) + '.zip';
        await sendZip(res, zipName, archive => {
            appendAttachments(archive, attachmentsRes.rows);
        });
    } catch (err) {
        logger.error(err.stack || String(err));
        if (!res.headersSent) res.status(500).json({ message: '压缩失败' });
        else res.destroy();
    }
});

module.exports = router;

