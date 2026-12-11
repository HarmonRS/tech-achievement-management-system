// 林木良种：详情表 + 相关字典表（建表 / 字段迁移，可重复执行）
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const db = require('../db');

const TABLE = 'achievement_forest_seed';

// 详情表最终字段：[列名, 类型]
const COLUMNS = [
    ['cert_no_abbr', 'TEXT'],
    ['cert_no', 'VARCHAR(100)'],
    ['applicant', 'TEXT'],
    ['approve_type', 'TEXT']
];

// 历史字段改名（按顺序执行）
const RENAMES = [
    ['seed_no', 'cert_no'],
    ['cert_no', 'cert_no_abbr'],
    ['seed_type', 'approve_type'],
    ['applicant_name', 'applicant']
];

// 已废弃字段（仅在该表没有数据时删除）
const DROPS = [
    'approve_date', 'approve_unit', 'deadline_date', 'breeders', 'applicant_id', 'tree_species',
    'variety_year', 'cultivation', 'main_use', 'scientific_name', 'classification', 'category',
    'suitable_area', 'characteristics'
];

// 林木良种用到的字典表
const DICT_TABLES = [
    ['dict_forest_seed_abbrs', '编号简称'],
    ['dict_forest_seed_classifications', '分类'],
    ['dict_planting_areas', '适宜种植范围']
];

// 字典预置数据
const ABBRS = ['国', '京', '津', '冀', '晋', '蒙', '辽', '吉', '黑', '沪', '苏', '浙', '皖', '闽', '赣', '鲁', '豫', '鄂', '湘', '粤', '桂', '琼', '渝', '川', '贵', '云', '藏', '陕', '甘', '青', '宁', '新', '台', '港', '澳'];
const CLASSIFICATIONS = ['用材林', '经济林', '防护林', '观赏植物', '转基因'];
const PLANTING_AREAS = [
    '北京市', '天津市', '河北省', '山西省', '内蒙古自治区', '辽宁省', '吉林省', '黑龙江省',
    '上海市', '江苏省', '浙江省', '安徽省', '福建省', '江西省', '山东省', '河南省',
    '湖北省', '湖南省', '广东省', '广西壮族自治区', '海南省', '重庆市', '四川省', '贵州省',
    '云南省', '西藏自治区', '陕西省', '甘肃省', '青海省', '宁夏回族自治区', '新疆维吾尔自治区',
    '台湾省', '香港特别行政区', '澳门特别行政区'
];

const DICT_SEEDS = [
    ['dict_forest_seed_abbrs', ABBRS],
    ['dict_forest_seed_classifications', CLASSIFICATIONS],
    ['dict_planting_areas', PLANTING_AREAS]
];

async function migrate() {
    const client = await db.pool.connect();
    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS ${TABLE} (
                id SERIAL PRIMARY KEY,
                achievement_id INTEGER REFERENCES achievements(id) ON DELETE CASCADE
            );
        `);

        const colRes = await client.query(
            'SELECT column_name FROM information_schema.columns WHERE table_name = $1',
            [TABLE]
        );
        const existing = new Set(colRes.rows.map((r) => r.column_name));

        for (const [from, to] of RENAMES) {
            if (existing.has(from) && !existing.has(to)) {
                await client.query(`ALTER TABLE ${TABLE} RENAME COLUMN ${from} TO ${to}`);
                console.log(`已重命名列: ${from} -> ${to}`);
                existing.delete(from);
                existing.add(to);
            }
        }

        const cntRes = await client.query(`SELECT COUNT(*)::int AS c FROM ${TABLE}`);
        const rowCount = cntRes.rows[0].c;

        for (const col of DROPS) {
            if (existing.has(col)) {
                if (rowCount === 0) {
                    await client.query(`ALTER TABLE ${TABLE} DROP COLUMN ${col}`);
                    console.log(`已删除废弃列: ${col}`);
                } else {
                    console.log(`列 ${col} 存在且表内有数据，保留`);
                }
            }
        }

        for (const [name, type] of COLUMNS) {
            await client.query(`ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS ${name} ${type}`);
        }

        await client.query(`CREATE INDEX IF NOT EXISTS idx_achievement_forest_seed_achievement ON ${TABLE}(achievement_id)`);
        await client.query(`DROP INDEX IF EXISTS idx_achievement_forest_seed_cert_no`);
        await client.query(`DROP INDEX IF EXISTS idx_achievement_forest_seed_no`);

        for (const [tableName, label] of DICT_TABLES) {
            await client.query(`
                CREATE TABLE IF NOT EXISTS ${tableName} (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(100) UNIQUE NOT NULL,
                    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                );
            `);
            console.log(`字典表就绪: ${tableName}（${label}）`);
        }

        for (const [tableName, values] of DICT_SEEDS) {
            for (const value of values) {
                await client.query(`INSERT INTO ${tableName} (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, [value]);
            }
            await client.query(`INSERT INTO ${tableName} (name) VALUES ('待定') ON CONFLICT (name) DO NOTHING`);
            console.log(`字典预置: ${tableName} 共 ${values.length + 1} 项`);
        }

        const finalRes = await client.query(
            'SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position',
            [TABLE]
        );
        console.log(`${TABLE} 结构就绪，共 ${finalRes.rows.length} 列：`);
        finalRes.rows.forEach((r) => console.log(`  ${r.column_name} : ${r.data_type}`));
    } catch (err) {
        console.error('迁移失败:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        process.exit();
    }
}

migrate();
