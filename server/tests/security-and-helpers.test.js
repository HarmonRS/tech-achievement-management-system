const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const {
    escapeCsvCell, sanitizeZipSegment, sanitizeZipFileName, uniqueZipEntry, safeResolveInRoot,
    validateUploadedFiles, parseAchievementInput, processContributors
} = require('../utils/achievementHelpers');
const { sanitizeNotificationHtml } = require('../utils/notificationHtml');
const { ALLOWED_ROLES, DEPARTMENT_ROLES, validPassword, pagination } = require('../utils/validation');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(__dirname, 'security-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

test('CSV escapes formulas before quoting and preserves text', () => {
    for (const input of ['=CMD', '+1', '-1', '@SUM', '  =1', '\ttext']) {
        assert.equal(escapeCsvCell(input), "'" + input);
    }
    assert.equal(escapeCsvCell('\rtext'), '"\'\rtext"');
    assert.equal(escapeCsvCell('正常文本'), '正常文本');
    assert.equal(escapeCsvCell('a,"b"'), '"a,""b"""');
    assert.equal(escapeCsvCell('=SUM(1,2)'), '"\'=SUM(1,2)"');
    assert.equal(escapeCsvCell(null), '');
});

test('ZIP names stay in one segment and collisions get unique names', () => {
    for (const input of ['../../etc/passwd', 'a\\b/c.pdf', '..', '.', '\0x\r\n', 'C:\\temp\\x']) {
        for (const sanitize of [sanitizeZipSegment, sanitizeZipFileName]) {
            const name = sanitize(input);
            assert.ok(name && name !== '.');
            assert.doesNotMatch(name, /[\\/\0-\x1f:]|\.\./);
        }
    }
    assert.equal(sanitizeZipFileName('成果材料.pdf'), '成果材料.pdf');
    const used = new Set();
    const entries = ['a/b.pdf', 'a\\b.pdf', 'a_b (2).pdf', 'A_B.pdf']
        .map(name => uniqueZipEntry(used, name, ['../paper', '项目/甲']).toLowerCase());
    assert.equal(new Set(entries).size, 4);
    for (const entry of entries) {
        assert.equal(entry.split('/').length, 3);
        assert.ok(!entry.includes('..'));
    }
});

test('upload paths reject traversal, absolute paths, sibling prefixes and the root itself', () => {
    for (const value of ['..', '.', '', '../outside', '..\\outside', 'a/../../outside',
        '../' + path.basename(temp) + '-old/x', '/etc/passwd', 'C:\\a', 'c:a', 'x\0y', '\\\\server\\x']) {
        assert.equal(safeResolveInRoot(temp, value), null, value);
    }
    assert.equal(safeResolveInRoot(temp, '2026/12/中文.pdf'), path.join(temp, '2026', '12', '中文.pdf'));
});

test('notification HTML strips active content and preserves WangEditor markup', () => {
    const html = sanitizeNotificationHtml(
        '<script>bad()</script><iframe srcdoc="<script>bad()</script>"></iframe>' +
        '<img src="https://example.org/a.png" alt="示例" onerror=bad() width="20">' +
        '<a href="java&#x73;cript:bad()">unsafe</a><a href="https://example.org" target="_blank">link</a>' +
        '<h2>标题</h2><p style="color:#abc;text-align:center;position:absolute;background-color:url(bad)">' +
        '<strong>内容</strong><br><span style="font-size:14px">文本</span></p>' +
        '<table><tbody><tr><td>项</td></tr></tbody></table><pre><code>code</code></pre>'
    );
    assert.doesNotMatch(html, /script|iframe|srcdoc|onerror|bad\(|position|url\(/i);
    for (const text of ['<h2>', '<strong>', '<img ', 'alt="示例"', 'href="https://example.org"',
        'color:#abc', 'text-align:center', 'font-size:14px', '<td>项</td>', '<pre><code>']) {
        assert.ok(html.includes(text), html);
    }
});

test('role, password and pagination boundaries', () => {
    assert.deepEqual(ALLOWED_ROLES, new Set(['super_admin', 'admin', 'user', 'maintainer', 'senior_user', 'intermediate_user']));
    assert.deepEqual(DEPARTMENT_ROLES, new Set(['user', 'admin', 'senior_user', 'intermediate_user']));
    for (const bad of [null, 123456, '', '      ', '12345']) assert.equal(validPassword(bad), false);
    assert.equal(validPassword('123456'), true);
    assert.deepEqual(pagination({ page: '-1', limit: '0' }, 10, 100), { page: 1, limit: 1, offset: 0 });
    assert.deepEqual(pagination({ page: '2', limit: '500' }, 20, 200), { page: 2, limit: 200, offset: 200 });
    assert.deepEqual(pagination({ page: '2x', limit: 'bad' }, 10, 100), { page: 1, limit: 10, offset: 0 });
});

test('achievement input rejects invalid JSON and types, trims keys and aligns main contributors', () => {
    for (const input of [{ details: '{' }, { details: '[]' }, { details: null }, { contributors: '{}' },
        { contributors: [null] }, { contributors: 'false' }]) assert.throws(() => parseAchievementInput(input));
    const parsed = parseAchievementInput({ details: '{"doi":" 123 "}', name: '  论文 ', contributors: '[{"name":"甲"}]' });
    assert.equal(parsed.name, '论文');
    assert.equal(parsed.parsedDetails.doi, '123');
    for (const type of ['paper', 'project', 'transformation']) {
        assert.equal(processContributors(type, parsed.parsedContributors)[0].isMain, true);
    }
});

function fixture(name, data) {
    const file = { path: path.join(temp, name), originalname: name };
    fs.writeFileSync(file.path, data);
    return file;
}

test('magic checks accept real signatures and text, and clean the entire batch on mismatch or read error', async () => {
    const text = fixture('中文.txt', '正常文本\n');
    const pdf = fixture('good.pdf', '%PDF-1.7\n');
    await validateUploadedFiles([text, pdf]);
    const fake = fixture('fake.jpg', '%PDF-1.7\n');
    await assert.rejects(validateUploadedFiles([text, pdf, fake]));
    for (const file of [text, pdf, fake]) assert.ok(!fs.existsSync(file.path));
    for (const data of ['MZ123', 'a\0b', '%PDF-1.7', Buffer.from([0xff, 0xfe, 0x61])]) {
        await assert.rejects(validateUploadedFiles([fixture('unsafe.txt', data)]));
    }
    const good = fixture('good.txt', 'hello');
    await assert.rejects(validateUploadedFiles([good, pdf]));
    assert.ok(!fs.existsSync(good.path));
});

// Use real routers and JWT middleware with isolated database, logging and SMS doubles.
let user, query, code, server, url, providerRequest;
const db = {
    async query(sql, params) {
        if (sql.includes('CREATE TABLE IF NOT EXISTS')) return { rows: [] };
        if (sql.startsWith('SELECT id, username, role, real_name, department, token_version')) return { rows: [user] };
        return query(sql, params);
    },
    pool: { async connect() { return { query, release() {} }; } }
};

before(async () => {
    process.env.JWT_SECRET = 'unit-test-only';
    process.env.UPLOAD_DIR = temp;
    process.env.UPLOAD_FALLBACK_DIRS = '';
    process.env.DOTENV_CONFIG_QUIET = 'true';
    process.env.DEEPSEEK_API_KEY = 'test';
    const stub = (id, exports) => { require.cache[require.resolve(id)] = { exports, loaded: true }; };
    stub('../db', db);
    stub('../utils/logger', { info() {}, warn() {}, error() {} });
    stub('../utils/sms', { CODE_TTL_MINUTES: 5, async sendVerifyCode(phone, value) { code = value; } });

    const app = express();
    app.use(express.json());
    for (const route of ['users', 'auth', 'achievements', 'notifications', 'dictionaries', 'logs', 'aiAnalysis']) {
        app.use('/' + route, require('../routes/' + route));
    }
    app.post('/chat/completions', (req, res) => {
        providerRequest = req.body;
        res.json({ choices: [{ message: { content: 'ok' } }] });
    });
    app.use((err, req, res, next) => res.status(500).json({ message: 'test error' }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port;
    process.env.DEEPSEEK_API_BASE_URL = url;
});
after(() => server?.close());

beforeEach(() => {
    user = { id: 1, username: '13800000000', role: 'super_admin', department: '甲', token_version: 1 };
    query = async sql => { throw new Error('Unexpected SQL: ' + sql); };
});

function request(method, route, body) {
    const token = jwt.sign({ id: 1, token_version: 1, role: 'super_admin' }, process.env.JWT_SECRET);
    const form = body instanceof FormData;
    const headers = { Authorization: 'Bearer ' + token };
    if (body && !form) headers['Content-Type'] = 'application/json';
    return fetch(url + route, { method, headers, body: form ? body : JSON.stringify(body) });
}

test('auth rejects query tokens and stale versions and uses current database permissions', async () => {
    const token = jwt.sign({ id: 1, token_version: 1 }, process.env.JWT_SECRET);
    assert.equal((await fetch(url + '/users?token=' + token)).status, 401);
    user.token_version++;
    assert.equal((await request('GET', '/users')).status, 401);
    user.token_version--;
    user.role = 'user';
    assert.equal((await request('GET', '/users')).status, 403);
});

test('maintainers cannot reset privileged accounts or set short passwords', async () => {
    user.role = 'maintainer';
    for (const role of ['maintainer', 'super_admin', 'admin']) {
        query = async sql => {
            assert.match(sql, /^SELECT role/);
            return { rows: [{ role }] };
        };
        const result = await request('PUT', '/users/2', { password: role === 'admin' ? 'short' : '123456' });
        assert.equal(result.status, role === 'admin' ? 400 : 403);
    }
});

test('invalid user and achievement IDs are rejected before queries', async () => {
    for (const route of ['/users/3abc', '/achievements/0', '/achievements/2147483648', '/achievements/1/attachments/-2']) {
        assert.equal((await request('DELETE', route)).status, 400);
    }
});

test('SMS rejects unsupported purposes and invalidates a code after five failed attempts', async () => {
    query = async () => ({ rows: [{ id: 1 }] });
    const phoneNumber = user.username;
    assert.equal((await request('POST', '/auth/send-code', { phoneNumber, type: 'other' })).status, 400);
    assert.equal((await request('POST', '/auth/send-code', { phoneNumber, type: 'reset' })).status, 200);
    assert.match(code, /^[1-9]\d{5}$/);
    for (const value of ['0', '0', '0', '0', '0', code]) {
        assert.equal((await request('POST', '/auth/reset-password', { phoneNumber, code: value, newPassword: '123456' })).status, 400);
    }
});

test('POST and PUT both reject disguised uploads and malformed details without leftovers', async () => {
    for (const method of ['POST', 'PUT']) {
        for (const [details, data] of [['{}', 'MZbinary'], ['[', 'text'], ['[]', 'text']]) {
            const form = new FormData();
            form.append('type', 'paper');
            form.append('details', details);
            form.append('files', new Blob([data]), 'test.txt');
            const response = await request(method, method === 'POST' ? '/achievements' : '/achievements/1', form);
            assert.equal(response.status, 400);
            assert.deepEqual(fs.readdirSync(temp, { recursive: true }).filter(name => name.endsWith('.txt')), []);
        }
    }
});

test('audit locks pending rows and prevents both submitter and contributor conflicts', async () => {
    assert.equal((await request('POST', '/achievements/audit/1', { status: 'pending' })).status, 400);
    for (const [row, expected] of [
        [null, 404], [{ status: 'approved' }, 400],
        [{ user_id: 1, status: 'pending' }, 403],
        [{ user_id: 2, status: 'pending', contributor_phones: '123, ' + user.username }, 403],
        [{ user_id: 2, status: 'pending' }, 200]
    ]) {
        const calls = [];
        query = async sql => {
            calls.push(sql);
            return { rows: row ? [row] : [] };
        };
        assert.equal((await request('POST', '/achievements/audit/1', { status: 'approved' })).status, expected);
        assert.equal(calls[0], 'BEGIN');
        assert.match(calls[1], /FOR UPDATE/);
        assert.equal(calls.at(-1), expected === 200 ? 'COMMIT' : 'ROLLBACK');
        assert.equal(calls.some(sql => sql.includes('INSERT INTO achievement_audit_history')), expected === 200);
    }
});

test('deletes keep attachments through commit, including when the transaction fails', async () => {
    for (const route of ['/achievements/1', '/achievements/1/attachments/2', '/notifications/1']) {
        const file = fixture('stored.txt', 'content');
        for (const fail of [true, false]) {
            const calls = [];
            query = async sql => {
                calls.push(sql);
                if (sql === 'COMMIT' && fail) throw new Error('simulated commit failure');
                assert.ok(fs.existsSync(file.path));
                return { rows: [{ file_path: 'stored.txt' }] };
            };
            assert.equal((await request('DELETE', route)).status, fail ? 500 : 200);
            assert.equal(calls.at(-1), fail ? 'ROLLBACK' : 'COMMIT');
            assert.equal(fs.existsSync(file.path), fail);
        }
    }
});

test('department renames lock and update user and achievement references in one transaction', async () => {
    const calls = [];
    query = async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [{ name: sql.startsWith('SELECT') ? '甲' : '乙' }] };
    };
    const response = await request('PUT', '/dictionaries/departments/2', { name: '乙' });
    assert.equal(response.status, 200);
    assert.equal(calls[0].sql, 'BEGIN');
    assert.match(calls[1].sql, /FOR UPDATE/);
    assert.match(calls[3].sql, /UPDATE users/);
    assert.match(calls[4].sql, /array_replace/);
    assert.deepEqual(calls[4].params, ['甲', '乙']);
    assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('AI applies role scope to every dataset query and includes all eleven types', async () => {
    for (const [role, expected] of [
        ['intermediate_user', ['approved', '甲']],
        ['senior_user', ['approved', '乙']],
        ['maintainer', ['pending', '乙']]
    ]) {
        user.role = role;
        const calls = [];
        query = async (sql, params) => {
            calls.push({ sql, params });
            if (sql.includes('GROUP BY type')) return { rows: Array.from({ length: 11 }, (_, i) => ({ type: String(i), count: 1 })) };
            return { rows: [{ count: 1 }] };
        };
        const result = await request('POST', '/aiAnalysis/achievements', {
            mode: 'deep', filters: { department: '乙', status: 'pending' }
        });
        assert.equal(result.status, 200);
        assert.equal(calls.length, 8);
        for (const { sql, params } of calls) {
            assert.deepEqual(params.slice(0, 2), expected);
            assert.match(sql, /status = \$1 AND owner_department = \$2/);
            if (sql.includes('department_scope')) assert.match(sql, /AND d.name = \$2/);
        }
        const prompt = JSON.parse(providerRequest.messages[1].content.split('\n').at(-1));
        assert.equal(prompt.byType.length, 11);
    }
    user.role = 'intermediate_user';
    user.department = null;
    assert.equal((await request('POST', '/aiAnalysis/achievements/stream', {})).status, 403);
});

test('user deletion clears nullable references before deleting the locked account', async () => {
    const calls = [];
    query = async sql => {
        calls.push(sql);
        return { rows: [] };
    };
    assert.equal((await request('DELETE', '/users/2')).status, 200);
    assert.equal(calls[0], 'BEGIN');
    assert.match(calls[1], /FOR UPDATE/);
    assert.match(calls[3], /UPDATE audit_logs SET user_id = NULL/);
    assert.match(calls[4], /UPDATE notifications SET publisher_id = NULL/);
    assert.match(calls[5], /UPDATE achievement_report SET approver_id = NULL/);
    assert.match(calls[6], /^DELETE FROM users/);
    assert.equal(calls[7], 'COMMIT');
});

test('super admin edits require a valid role and department, and map duplicate usernames to 400', async () => {
    const valid = { username: user.username, role: 'senior_user', department: '甲' };
    for (const change of [{ role: 'owner' }, { department: ' ' }, { password: 'short' }]) {
        assert.equal((await request('PUT', '/users/2', { ...valid, ...change })).status, 400);
    }
    query = async sql => {
        if (sql.startsWith('SELECT')) return { rows: [{}] };
        assert.match(sql, /role IS DISTINCT FROM \$2::varchar/);
        throw Object.assign(new Error('duplicate'), { code: '23505' });
    };
    assert.equal((await request('PUT', '/users/2', valid)).status, 400);
});

test('intermediate detail access requires approval and a department or contributor match', async () => {
    user.role = 'intermediate_user';
    for (const [status, department, colleague, expected] of [
        ['approved', '甲', false, 200], ['approved', '乙', true, 200],
        ['approved', '乙', false, 403], ['pending', '甲', true, 403]
    ]) {
        query = async sql => {
            if (sql.startsWith('SELECT * FROM achievements')) {
                return { rows: [{ type: 'paper', status, assigned_departments: [department], contributors: [{ phone: '123' }] }] };
            }
            if (sql.includes('FROM users WHERE department')) return { rows: colleague ? [{}] : [] };
            return { rows: [] };
        };
        assert.equal((await request('GET', '/achievements/2')).status, expected);
    }
});

test('ZIP export waits for attachment queries and both archives contain unique sanitized paths', async () => {
    fixture('archive.txt', 'text');
    let fail = true;
    query = async sql => {
        if (sql.includes('FROM achievement_attachments')) {
            if (fail) throw new Error('private database error');
            return { rows: ['a/b.txt', 'a\\b.txt'].map(file_name => ({
                file_name, file_path: 'archive.txt', type: '../paper', achievement_name: '../../name'
            })) };
        }
        if (sql.includes('dict_leader_departments')) return { rows: [] };
        return { rows: [{ id: 1, name: '项目' }] };
    };
    const error = await request('GET', '/achievements/export/zip');
    assert.equal(error.status, 500);
    assert.match(error.headers.get('content-type'), /application\/json/);
    assert.doesNotMatch(await error.text(), /private/);
    fail = false;
    for (const route of ['/achievements/export/zip', '/achievements/1/attachments/zip']) {
        const result = await request('GET', route);
        assert.equal(result.status, 200);
        assert.match(result.headers.get('content-type'), /application\/zip/);
        const data = Buffer.from(await result.arrayBuffer());
        const entries = [];
        for (let pos = data.indexOf('PK\x01\x02'); pos >= 0; pos = data.indexOf('PK\x01\x02', pos + 4)) {
            entries.push(data.toString('utf8', pos + 46, pos + 46 + data.readUInt16LE(pos + 28)));
        }
        const files = entries.filter(name => name.endsWith('.txt'));
        assert.equal(files.length, 2);
        assert.notEqual(files[0], files[1]);
        for (const name of files) assert.doesNotMatch(name, /\.\.|\\|^\//);
    }
    fs.unlinkSync(path.join(temp, 'archive.txt'));
});

test('AI failures mask internal errors on both endpoints', async () => {
    query = async () => { throw new Error('private database error'); };
    for (const route of ['/aiAnalysis/achievements', '/aiAnalysis/achievements/stream']) {
        const response = await request('POST', route, {});
        assert.equal(response.status, 500);
        assert.doesNotMatch(await response.text(), /private database error/);
    }
});

test('all backend JavaScript modules compile without executing them', () => {
    function checkDirectory(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory() && entry.name !== 'node_modules') checkDirectory(file);
            if (entry.isFile() && entry.name.endsWith('.js')) {
                compileFunction(fs.readFileSync(file, 'utf8'), ['exports', 'require', 'module', '__filename', '__dirname'], { filename: file });
            }
        }
    }
    checkDirectory(root);
});
