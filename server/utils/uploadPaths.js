const fs = require('node:fs');
const path = require('node:path');

const getUploadRootDir = () => path.resolve(__dirname, '..', process.env.UPLOAD_DIR || 'uploads');

function safeResolveInRoot(rootDir, relativePath) {
    if (typeof relativePath !== 'string' || !relativePath || /[:\0]/.test(relativePath)
        || path.win32.isAbsolute(relativePath)) return null;
    const root = path.resolve(rootDir);
    const parts = relativePath.split(/[\\/]/);
    if (parts.includes('..')) return null;
    const fullPath = path.resolve(root, ...parts);
    const relative = path.relative(root, fullPath);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;

    // Reject symbolic links and junctions below the configured upload root.
    let current = root;
    try {
        for (const part of relative.split(path.sep)) {
            current = path.join(current, part);
            if (fs.lstatSync(current).isSymbolicLink()) return null;
        }
    } catch (err) {
        if (err.code !== 'ENOENT') return null;
    }
    return fullPath;
}

function findFile(relativePath) {
    const fallbacks = (process.env.UPLOAD_FALLBACK_DIRS || '').split(',')
        .map(dir => dir.trim()).filter(Boolean).map(dir => path.resolve(__dirname, '..', dir));
    const roots = new Set([getUploadRootDir(), ...fallbacks, path.resolve(__dirname, '../uploads')]);
    for (const root of roots) {
        const file = safeResolveInRoot(root, relativePath);
        if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
    return null;
}

function cleanupUploadedFiles(files = []) {
    for (const file of files) {
        if (!file?.path) continue;
        try {
            fs.unlinkSync(file.path);
        } catch (err) {
            if (err.code !== 'ENOENT') console.warn('删除附件文件失败', err);
        }
    }
}

function removeStoredFiles(rows) {
    for (const row of rows) {
        try {
            const file = findFile(row.file_path);
            if (file) cleanupUploadedFiles([{ path: file }]);
        } catch (err) {
            console.warn('查找附件文件失败', err);
        }
    }
}

module.exports = { getUploadRootDir, safeResolveInRoot, findFile, cleanupUploadedFiles, removeStoredFiles };
