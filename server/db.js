const { Pool, types } = require('pg');
require('dotenv').config();

// PostgreSQL 的 DATE 默认会被 node-postgres 解析成“服务器本地零点”的 Date 对象，
// 序列化成 JSON 后变成 UTC 时间（例如 2023-08-04 → 2023-08-03T16:00:00.000Z），
// 前端直接展示时会少一天。这里让 DATE 原样返回 YYYY-MM-DD 字符串。
types.setTypeParser(1082, (value) => value);

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_DATABASE || process.env.DB_NAME,
    password: String(process.env.DB_PASSWORD || ''),
    port: process.env.DB_PORT,
});

// 监听连接池错误，防止空闲客户端错误导致程序崩溃
pool.on('error', (err, client) => {
    console.error('Unexpected error on idle client', err);
});

module.exports = {
    query: (text, params) => pool.query(text, params),
    pool
};
