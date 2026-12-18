const path = require('node:path');
const fs = require('node:fs');
const FileType = require('file-type');
const { cleanupUploadedFiles, safeResolveInRoot } = require('./uploadPaths');

function sanitizeZipSegment(name) {
    const segment = String(name ?? '').normalize('NFC')
        .replace(/[\\/:*?"<>|\x00-\x1f\x7f-\x9f]|\.\.+/g, '_')
        .trim().replace(/[. ]+$/, '');
    return segment || '_';
}

const sanitizeZipFileName = sanitizeZipSegment;

function uniqueZipEntry(used, fileName, directories = []) {
    const prefix = directories.map(dir => sanitizeZipSegment(dir) + '/').join('');
    const name = sanitizeZipFileName(fileName);
    const { name: stem, ext } = path.posix.parse(name);
    let entry = prefix + name;
    let suffix = 2;
    while (used.has(entry.toLowerCase())) {
        entry = prefix + stem + ' (' + suffix++ + ')' + ext;
    }
    used.add(entry.toLowerCase());
    return entry;
}

function escapeCsvCell(val) {
    let text = String(val ?? '');
    if (/^\s*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

const mimeByExtension = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.zip': 'application/zip',
    '.rar': 'application/x-rar-compressed',
    '.7z': 'application/x-7z-compressed'
};

// file-type reports the same container MIME for all legacy Office documents.
const officeStreams = {
    '.doc': ['WordDocument'],
    '.xls': ['Workbook', 'Book'],
    '.ppt': ['PowerPoint Document']
};
const allowedExtensions = new Set([...Object.keys(mimeByExtension), ...Object.keys(officeStreams), '.txt']);

async function hasOfficeStream(file, names) {
    const bytes = await fs.promises.readFile(file);
    // CFB directory entries are 128 bytes, with a UTF-16 name and stream type 2.
    for (let i = 512; i + 128 <= bytes.length; i += 128) {
        if (bytes[i + 66] !== 2) continue;
        const length = bytes.readUInt16LE(i + 64);
        if (length >= 4 && length <= 64 && names.includes(bytes.toString('utf16le', i, i + length - 2))) return true;
    }
    return false;
}

async function isPlainText(file) {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let first = true;
    for await (const chunk of fs.createReadStream(file)) {
        const text = decoder.decode(chunk, { stream: true });
        if (first && /^(MZ|#!)/.test(text)) return false;
        if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return false;
        first = false;
    }
    decoder.decode();
    return true;
}

async function validateUploadedFiles(files = []) {
    try {
        for (const file of files) {
            const ext = path.extname(file.originalname).toLowerCase();
            const detected = await FileType.fromFile(file.path);
            let valid = false;
            if (ext === '.txt') {
                valid = !detected && await isPlainText(file.path);
            } else if (officeStreams[ext]) {
                valid = detected?.mime === 'application/x-cfb' && await hasOfficeStream(file.path, officeStreams[ext]);
            } else {
                valid = !!detected && detected.mime === mimeByExtension[ext];
            }
            if (!valid) throw new Error('文件内容与扩展名不匹配');
        }
    } catch (err) {
        cleanupUploadedFiles(files);
        throw err;
    }
}

function parseAchievementInput(body = {}) {
    const { details = {}, contributors = [], name, achievement_date, remarks } = body;
    const parsedDetails = typeof details === 'string' ? JSON.parse(details) : details;
    const parsedContributors = typeof contributors === 'string' ? JSON.parse(contributors) : contributors;
    const isObject = value => value !== null && typeof value === 'object' &&
        [null, Object.prototype].includes(Object.getPrototypeOf(value));
    if (!isObject(parsedDetails) || !Array.isArray(parsedContributors) || !parsedContributors.every(isObject)) {
        throw new TypeError('成果详情或完成人格式错误');
    }
    const trim = value => typeof value === 'string' ? value.trim() : value;
    for (const key of ['patent_no', 'reg_no', 'standard_no', 'cert_no', 'doi']) {
        if (Object.hasOwn(parsedDetails, key)) parsedDetails[key] = trim(parsedDetails[key]);
    }
    return { parsedDetails, parsedContributors, name: trim(name), achievement_date: trim(achievement_date), remarks };
}

function processContributors(type, contributors) {
    const list = contributors.map(c => ({
        ...c,
        phone: typeof c.phone === 'string' ? c.phone.trim() : c.phone,
        ranking: c.ranking ? parseInt(c.ranking, 10) : null
    }));
    if (type === 'paper') {
        const roles = ['第一作者', '共同第一作者', '通讯作者', '共同通讯作者'];
        for (const c of list) c.isMain = roles.includes(c.role);
    } else if (!['project', 'transformation'].includes(type)) {
        const lowest = list.reduce((n, c) => Number.isFinite(c.ranking) ? Math.min(n, c.ranking) : n, Infinity);
        for (const c of list) c.isMain = c.ranking === lowest;
    }
    if (['paper', 'project', 'transformation'].includes(type) && !list.some(c => c.isMain)) {
        for (const c of list) c.isMain = true;
    }
    return list.sort((a, b) => (a.ranking || Infinity) - (b.ranking || Infinity));
}

module.exports = {
    sanitizeZipSegment, sanitizeZipFileName, uniqueZipEntry, escapeCsvCell, safeResolveInRoot,
    validateUploadedFiles, allowedExtensions, parseAchievementInput, processContributors
};
