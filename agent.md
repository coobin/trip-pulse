# TripPulse · AI 项目指南

TripPulse 是自托管的机票和酒店价格监控服务。用户在中文看板上试搜、选定行程或酒店、设置阈值。机票监控可选携程网页或飞猪 FlyAI，同一酒店可同时监控飞猪和携程。服务定时查价，把每次结果写入 SQLite，达到条件时通过 Bark 推送。Google Flights 只用于手动比价。

[价格监控调研](docs/price-monitoring-research.md)记录了改版前的方案评估。当前行为以本指南和源码为准。

## 从哪里读代码

| 要改的功能 | 入口和数据流 |
| --- | --- |
| 看板、弹窗、图表 | `public/index.html`、`public/style.css`、`public/app.js`。原生 JS，无前端构建。加载时和每 60 秒执行 `refreshAll()`。 |
| 看板登录 | `src/authelia.js` 在静态资源和所有 API 前核验 Authelia 会话及账号名单。配置见 README 的 Authelia 章节。核验失败不放行，定时任务从进程内直接调用。 |
| API、调度、看板字段 | `src/server.js` 同时提供 Express 静态文件和 JSON API。`setupCron()` 注册任务，`enrichWatch()` 组装 `GET /api/overview`。 |
| 选票与监控 | `public/picker.js` → `POST /api/flights/legs` → `src/flights.js` 的 `searchLegs`。携程预览可异步轮询，定时查价重新取价，`matchQuote` 只比较选定组合。 |
| 携程网页 | `src/ctrip.js` 用 Playwright 读取列表，选定去程后再读返程。按进程串行，Linux 最多保留一个往返预览页 5 分钟，选去程时会再核对当前列表，定时任务重新查询。检查 Docker 的 Chromium、Xvfb 和 Compose 的 init 选项。 |
| 携程会话 | `public/ctrip.js` → `/api/ctrip/status` 和 `/api/ctrip/session` → `src/ctrip-session.js`。只显示携程官方登录码，确认个人中心访问成功后保存。各浏览上下文隔离，浏览器空闲 90 秒后关闭。 |
| 酒店选店与查价 | `public/hotels.js` → `/api/hotels/preview`。携程在 `src/ctrip-hotel.js` 使用共享队列和浏览器，核对订单日期、人数、房间数、酒店编号，从房型报价取每晚价。飞猪在 `src/flyai.js` 按 shId 匹配。 |
| 飞猪搜索与匹配 | `src/flyai.js` 的 `searchFlightsRaw` / `searchHotelsRaw` 供预览和监控共用。复用 `callFlyai` 串行调用 CLI，最小间隔 2.8 秒，限流时最多重试两次。 |
| 手动国际比价 | `POST /api/flights/compare` → `src/serpapi.js` 的 `resolveIata` 和 `searchGoogleFlights`。可在设置里填 SerpApi Key，结果不入监控历史。 |
| 查价与通知 | `src/monitor.js` 的 `runCheckAll` → 分项查询 → 写记录 → 判断新低、目标价、机票余票和冷却 → `src/bark.js`。 |
| 存储与迁移 | `src/db.js` 在导入时打开 SQLite、建表和补列。改字段时同时检查旧库迁移、创建和更新 SQL、API 返回值及表单回填。 |

## 改动时要保留的行为

- **选航班**　新建默认携程。每项独立保存 `source` 和 `selection`。同一平台、航线和日期下，用有序航班号加首段出发时间匹配方向。多选返程时只取已选组合中最低总价。指定行程未命中记 `empty`，平台故障记 `error`，均不报警、不回退其他平台。旧飞猪任务仍使用 `preferred_flight` 等手填字段。
- **切换页面**　`src/previews.js` 从完成时起保留携程机票结果 15 分钟，酒店及手动查价仍为 90 秒。页面隐藏时暂停轮询，恢复时继续读取原任务。只有机票预览过期（`PREVIEW_EXPIRED` 或本地剩余时间用完）才自动按原条件重查一次。切换路线或关闭弹窗须终止轮询。已选返程与新报价按完整航班标识取交集，未命中时提示，不自动改选。
- **携程登录**　`batchSearch` 即使返回 200 和 success，也可能有 `data.needUserLogin=true`。优先判定登录要求，记 error，不能按无票入库。已登录会话失效后启用的携程任务通过 Bark 提醒一次，失败可重试。会话版本隔离重登和旧请求。携程管理操作限制同源，反向代理须保留原始 Host 和端口。严禁提交、输出或在 API 返回 `DATA_DIR/ctrip/session.json` 和 Cookie。登录请求令牌仅返回给发起页面。二维码只在同一登录请求中短暂展示。
- **价格**　普通往返以选定去程后的完整报价为准，不能把首屏起价与返程价相加。两张单程模式才交换起止地分别查价，相加并保留两条链接。改选路线或组合时增加 `revision`，历史表和 CSV 保留全部轮次，统计和冷却从新版本重新计算。
- **携程卡片**　`readCards` 在浏览器中执行，列表、展开和选择复用同一匹配规则。航班号可来自 `.plane-No` 或 `airlineName` 标识。往返组合标识须核对并去掉去程前缀，避免将去程号写入返程。禁止只按时间、行号或航司选择。按钮可能同时显示「选为去程」和余票。页面分批加载，查指定航班时会在停滞后向上回滚再下拉。去程未匹配时自动重新搜索一次。若重试仍有列表不完整或选取期间卡片变化的迹象，记 error。排查时看日志中的 expected（接口最大批次）、rendered（卡片数）、parsed（可解析报价数），数量仅作加载参考，不参与计价。
- **航段展示**　携程候选行展示航班号、起降和中转摘要。选定去程和查价命中的返程尽量展开详情。监控卡片读 `extra_info.journeys` 经 `enrichWatch` 解析后的 `stats.extra.journeys`，详情缺失时留摘要。
- **酒店**　每个监控共用日期和目标价，平台选择、编号、轮次及冷却在 `hotel_channels`。按平台和轮次统计每晚价格，同一轮有效价才比较差额。双平台必须分别选店。旧飞猪无编号时只允许唯一同名匹配。禁止用其他酒店、其他日期或其他平台的价格补缺。起价保留在 price，仅各平台 extra_info.free_cancel 的已核实免费取消价参与酒店推送，独立统计新低和冷却。截止时间使用酒店当地时间并保留 UTC 偏移。飞猪起价仅展示。飞猪详情用 src/fliggy-hotel.js 按选定编号、日期和人数核对卖家套餐。淘宝会话独立保存，不输出或提交会话、登录令牌及原始响应。
- **余票阈值** 机票余票阈值大于 0 时才参与余票提醒。设为 0 表示仅监控价格，仍可保留查询返回的原始余票记录。
- **价格与状态**　`latest_status` 和 `latest_checked_at` 来自最近一次查询。价格、航段和预订链接来自最近一次成功且有价格的记录。机票本轮 `empty` 或 `error` 时旧价只作上次成功记录展示。历史新低要与本次入库前的最低价比较。
- **历史记录**　用 `watch_type` 和 `watch_id` 一起定位。只有前端 `renderRecords` 折叠同一监控项连续相同的价格、匹配名称、余票、状态和错误。A → B → A 应显示三次。`/api/records` 返回原始行，`/api/records.csv` 导出全部记录。删除监控项会同时删除其价格历史，暂停监控用 `enabled`。

## 本地开发与验证

推荐 Node.js 24，与 Dockerfile 一致。项目用 ESM 和内置 `node:sqlite`。在仓库根目录运行，首次安装依赖用 `npm ci`。离线回归用 `npm test`，未配置 lint 脚本。

```sh
for file in src/*.js public/*.js; do node --check "$file" || exit 1; done
git diff --check
```

**启动前先确认是否允许真实查价和推送。** 机票表为空时会自动补一条长沙往返巴厘岛的监控。无历史记录时，服务启动 3 秒后发起首轮查价。离线测试用独立副本、临时数据库和模拟 FlyAI CLI，隔离真实密钥及 Bark 地址。

- 实际运行用 `npm start`，默认访问 `http://localhost:8787`。按 `.env.example` 配置，保留已有 `.env`。启动和读取概览都可能将 `FLYAI_API_KEY` 写入 `~/.flyai/config.json`。
- `db.js` 在 `server.js` 手动加载 `.env` 前执行。指定隔离目录时从进程环境传入 `DATA_DIR`。已有库以 `settings` 表为准，通知开关存为字符串。定时任务按 `Asia/Shanghai` 运行，默认每 30 分钟一次，网页保存设置后可热更新。
- 新建启用的机票由服务端异步首查，启用新酒店或增加未查过的平台后，网页另调 `POST /api/run-now`。单项查价要同时传 `onlyType` 和 `onlyId`，该路径会检查已停用项。全量只查启用项。已有任务运行时返回 `skipped: true`，不会排队。
- 改查价流程后，用同一监控项核对预览、保存、实际查价结果、概览和历史。改推送时检查 `/api/alerts` 的 `bark_status`，仅成功推送更新冷却状态。改页面时在浏览器验证对应交互和刷新后的数据。

## 数据与交付

- 服务监听 `0.0.0.0`。家庭实例已启用 Authelia。未配置时仅限隔离开发环境。`/api/settings` 会返回密钥和推送地址。仅在受信网络或有访问控制的入口使用，日志、截图和提交中排除敏感值。
- 先在本地修改和验证，检查 `git status`，仅提交本次变更，通过 SSH 推送到关联的 GitHub 仓库。纯文档改动无需重建服务。
- 部署前核对目标主机和 Compose 覆盖文件。保留服务器的 `.env`、`data/`、`Dockerfile.local` 和 `docker-compose.override.yml`（如有）。默认挂载 `./data:/app/data`，数据库为 `tracker.db`，启用 WAL。迁移前做 SQLite 一致性备份。
- 部署后核对 `docker compose ps`、服务日志、首页和 `/api/overview`。启用 Authelia 后未登录访问域名首页应跳转认证，直连首页应转到配置的首个 HTTPS 入口，匿名 API 应返回 401。核对已登录概览时使用浏览器现有会话，不复制 Cookie。查价是否成功以任务结果和新写入的记录为准。
