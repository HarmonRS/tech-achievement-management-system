# 科技成果管理系统

本单位科技成果录入、审核、修改、统计与导出系统。生产部署在内网 `https://192.168.9.9/`，运行在 Windows 主机上。

## 技术栈

- 前端：React 19 + Ant Design 6 + Create React App 5，产物为 `client/build`
- 后端：Node.js 22 + Express 5，入口 `server/index.js`，默认端口 5000
- 数据库：PostgreSQL 17，库名 `stsystem`
- 反向代理：nginx 1.29.4（80 / 443，自签证书）
- 服务托管：NSSM（`STsystem_local_backend`、`STsystem_network_nginx`）

## 目录

```
client/            前端源码（src/）与工程配置
server/            后端（routes/、middleware/、scripts/、uploads/、logs/）
database/          建表脚本 schema.sql、增量迁移 migrations/
docs/              架构、运维、设计文档与维护通知
static/            静态资源
backup_tool.py     手工备份工具
nginx.conf         项目内 nginx 配置参考
```

`server/.env`、`node_modules`、`client/build`、`server/uploads`、`server/logs` 不入库，部署机上单独存在。2026-12-18 起，附件下载、导出统一经后端鉴权接口，Nginx 对 `/uploads/` 直接返回 403。

## 本地运行（概要）

```bash
# 1. 数据库：建库并按 database/schema.sql 建表（或使用 server/scripts 下的初始化脚本）
# 2. 后端
cd server
npm install
copy .env.example .env   # 按实际数据库、JWT、第三方 Key 修改
npm start                # http://localhost:5000

# 3. 前端
cd client
npm install
npm start                # 开发模式；生产用 npm run build 输出到 client/build
```

后端环境变量见 `server/.env.example`（`PORT`、`DB_*`、`JWT_SECRET`、`UPLOAD_DIR`、`AI_*` 等）。

## 文档

- [系统架构与运维方案](docs/系统架构与运维方案.md)：部署结构、服务、数据库、部署与备份回滚
- [系统现状与功能设计说明](docs/系统现状与功能设计说明.md)：现行功能、权限、数据口径与校验规则
- [运维记录](docs/运维记录.md)：逐次需求、改动、测试、部署与回滚记录
- [审核退回改造-改动说明-20261211](docs/审核退回改造-改动说明-20261211.md)：驳回后修改重提设计
- [部署现状说明-20261210](docs/部署现状说明-20261210.md)：早期服务器巡检快照
- [维护通知](docs/维护通知/)：历次面向用户的系统调整通知

## 说明

- 所有成果类型共用主表 `achievements`，详情分表存储；审核历史在 `achievement_audit_history`
- 成果日期统一以 `achievements.achievement_date` 为准；论文另有旧字段 `publish_date`，现已与 `achievement_date` 自动同步
- 所有代码改动需按“核对—备份—拉取/迁移/构建—测试—重启—验收”的流程进行，具体见《系统架构与运维方案》和《运维记录》；后端部署前执行 `npm test`（`server\tests\`）
