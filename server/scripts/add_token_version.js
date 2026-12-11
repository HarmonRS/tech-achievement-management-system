const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const db = require('../db');

async function run() {
    try {
        console.log('正在添加 token_version 字段...');
        await db.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER DEFAULT 0');
        console.log('成功添加 token_version 字段');
        process.exit(0);
    } catch (err) {
        console.error('执行失败:', err);
        process.exit(1);
    }
}

run();
