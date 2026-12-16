# TripPulse · AI 项目指南

TripPulse 是自托管的机票和酒店价格监控服务。用户在中文看板上试搜、选定行程或酒店、设置阈值。服务定时从飞猪 FlyAI 查价，把每次结果写入 SQLite，达到条件时通过 Bark 推送。Google Flights 只用于手动比价。

要接入携程、增加监控平台或改造往返选票，先读[价格监控调研](docs/price-monitoring-research.md)，其中区分了现有能力、实测限制和设计建议。

## 从哪里读代码

| 要改的功能 | 入口和数据流 |
| --- | --- |
| 看板、弹窗、图表 | `public/index.html`、`public/style.css`、`public/app.js`。原生 JS，无前端构建。加载时和每 60 秒执行 `refreshAll()`。 |
| API、调度、看板字段 | `src/server.js` 同时提供 Express 静态文件和 JSON API。`setupCron()` 注册任务，`enrichWatch()` 组装 `GET /api/overview`。 |
| 机酒搜索与匹配 | `src/flyai.js` 的 `searchFlightsRaw` / `searchHotelsRaw` 供预览和监控共用。复用 `callFlyai` 串行调用 CLI，最小间隔 2.8 秒，限流时最多重试两次。 |
| 手动国际比价 | `POST /api/flights/compare` → `src/serpapi.js` 的 `resolveIata` 和 `searchGoogleFlights`。可在设置里填 SerpApi Key，结果不入监控历史。 |
| 查价与通知 | `src/monitor.js` 的 `runCheckAll` → 分项查询 → 写记录 → 判断新低、目标价、机票余票和冷却 → `src/bark.js`。 |
| 存储与迁移 | `src/db.js` 在导入时打开 SQLite、建表和补列。改字段时同时检查旧库迁移、创建和更新 SQL、API 返回值及表单回填。 |

## 改动时要保留的行为

- **选航班**　`POST /api/flights/preview` 返回候选，前端将选中方案的航班号去重后用 `+` 连接。普通单程或往返共用 `preferred_flight`。只有偏好留空才取最低价。指定航班未命中应记录 `empty`，跳过报警，不能把其他航班的低价记到该监控项。
- **自由组合**　`combo_mode` 开启且有 `back_date` 时分别查两个单程，返程交换起止地并用 `preferred_back_flight`。两边都选到才合计总价，余票取已知值中的最小值。当前 `pickFlight` 按无序子串匹配，改动时覆盖航班号前缀相同、多余航段、仅指定返程和单边未命中。
- **航段展示**　预览读 `journeysDetail`，看板读 `extra_info.journeys` 经 `enrichWatch` 解析后的 `stats.extra.journeys`。两处共用 `renderFlightSegments`，逐段显示去返程和中转起降时间，旧记录保留摘要回退。
- **酒店**　按每晚价格比较。当前用名称双向包含匹配，未命中时取首个有效报价。排查错店先核对 `matched_name` 和 `extra_info.exact_match`，预览的 `shId` 未用于持续匹配。
- **价格与状态**　`latest_status` 和 `latest_checked_at` 来自最近一次查询。价格、航段和预订链接来自最近一次成功且有价格的记录。本轮 `empty` 或 `error` 时仍可能显示旧价。历史新低要与本次入库前的最低价比较。
- **历史记录**　用 `watch_type` 和 `watch_id` 一起定位。只有前端 `renderRecords` 折叠同一监控项连续相同的价格、匹配名称、余票、状态和错误。A → B → A 应显示三次。`/api/records` 返回原始行，`/api/records.csv` 导出全部记录。删除监控项会同时删除其价格历史，暂停监控用 `enabled`。

## 本地开发与验证

推荐 Node.js 24，与 Dockerfile 一致。项目用 ESM 和内置 `node:sqlite`。在仓库根目录运行，首次安装依赖用 `npm ci`。目前没有配置 test 或 lint 脚本。

```sh
for file in src/*.js public/app.js; do node --check "$file" || exit 1; done
git diff --check
```

**启动前先确认是否允许真实查价和推送。** 机票表为空时会自动补一条长沙往返巴厘岛的监控。无历史记录时，服务启动 3 秒后发起首轮查价。离线测试用独立副本、临时数据库和模拟 FlyAI CLI，隔离真实密钥及 Bark 地址。

- 实际运行用 `npm start`，默认访问 `http://localhost:8787`。按 `.env.example` 配置，保留已有 `.env`。启动和读取概览都可能将 `FLYAI_API_KEY` 写入 `~/.flyai/config.json`。
- `db.js` 在 `server.js` 手动加载 `.env` 前执行。指定隔离目录时从进程环境传入 `DATA_DIR`。已有库以 `settings` 表为准，通知开关存为字符串。定时任务按 `Asia/Shanghai` 运行，默认每 30 分钟一次，网页保存设置后可热更新。
- 新建机票由服务端异步首查，新建酒店由网页另调 `POST /api/run-now`。单项查价要同时传 `onlyType` 和 `onlyId`，该路径会检查已停用项。全量只查启用项。已有任务运行时返回 `skipped: true`，不会排队。
- 改查价流程后，用同一监控项核对预览、保存、实际查价结果、概览和历史。改推送时检查 `/api/alerts` 的 `bark_status`，发送失败或未配置 Bark 也会更新冷却状态。改页面时在浏览器验证对应交互和刷新后的数据。

## 数据与交付

- 服务监听 `0.0.0.0`，应用内没有鉴权。`/api/settings` 会返回密钥和推送地址。仅在受信网络或有访问控制的入口使用，日志、截图和提交中排除敏感值。
- 先在本地修改和验证，检查 `git status`，仅提交本次变更，通过 SSH 推送到关联的 GitHub 仓库。纯文档改动无需重建服务。
- 部署前核对目标主机和 Compose 覆盖文件。保留服务器的 `.env`、`data/`、`Dockerfile.local` 和 `docker-compose.override.yml`（如有）。默认挂载 `./data:/app/data`，数据库为 `tracker.db`，启用 WAL。迁移前做 SQLite 一致性备份。
- 部署后核对 `docker compose ps`、服务日志、首页和 `/api/overview`。查价是否成功以任务结果和新写入的记录为准。
