# TripPulse

轻量、自托管的 **机酒价格自动监控服务**（Docker + 携程网页 / FlyAI 实时数据 + SQLite 历史记录 + Web 走势看板 + Bark 推送）。

- **定时自动巡检**：默认每 30 分钟查一次，支持在网页看板里随时热修改 Cron 表达式
- **完整历史留档**：每一次查询的价格、余票、匹配航班/房源全部存入 SQLite（`./data/tracker.db`），支持一键导出 CSV
- **内置 Web 走势看板**：自带 SVG 价格折线图、Top 报价展开、酒店「试搜预览」精准添加、Bark 报警日志
- **Bark 智能推送**：跌破目标价 / 创历史新低 / 余票告急立即推到手机，点通知直达预订链接，自带同价冷却防刷屏

---

## 携程选票与查价

1. 点击「添加机票监控」，默认使用携程。已有飞猪任务也可直接点「添加携程监控」，带入城市、日期和阈值，原任务不变。
2. 选择「往返票」，搜索并选中去程。可按航班号、航司或中转地筛选，按价格、出发时间或直飞优先排序。勾选一个或多个可接受的返程，检查目标价后保存。没有合适的组合时可改为「两张单程」，分开选择、分别购买。
3. 监控以选中组合中的最低有效价为准。普通往返用平台返回的组合总价，两张单程才相加。修改航班组合会重新统计最低价，旧记录保留在历史和 CSV。每个监控项只记一个平台，跨平台可分开添加。
4. 「携程核价」打开同航线和日期的搜索页面。携程使用独立浏览器读取 1 位成人的公开网页列表起价，不使用个人登录态，会员优惠、行李、税费和最终结算价以预订页面为准。未识别的城市可填三字码。网页分批返回结果，未必覆盖全部航班。遇登录、验证、超时或航班改时请重新核对，不会用其他航班或平台的报价替代。
5. Google Flights 仅供手动比价。配置 SerpApi 后可点选有可用令牌的去程查看返程，分步请求可能消耗额外调用额度。

Docker 镜像含 Chromium、Xvfb 和中文字体，使用本仓库的 Compose 设置运行。直接运行请先安装 Google Chrome，或通过 `CTRIP_BROWSER_PATH` 指定浏览器可执行文件。默认需要图形环境，Linux 无桌面可用 `xvfb-run -a npm start`。运行 `npm test` 可离线检查匹配、计价和数据库升级。服务没有内置登录保护，请只在可信网络使用。

## 快速部署（Docker）

### 1. 克隆仓库到服务器

```bash
git clone https://github.com/coobin/trip-pulse.git
cd trip-pulse
```

### 2. 配置环境变量

```bash
test -f .env || cp .env.example .env
```

编辑 `.env`，如需飞猪监控，填入你的飞猪官方 FlyAI Key（获取地址：https://flyai.open.fliggy.com/ ）和 Bark 推送地址：

```env
FLYAI_API_KEY=你的飞猪API_Key
BARK_URL=https://api.day.app/你的BarkKey
BARK_GROUP=TripPulse
CRON_SCHEDULE=*/30 * * * *
PORT=8787
```

> `BARK_URL` 也可以先留空，容器启动后在网页右上角「⚙ 设置 & Bark」里直接填写并点击「发送测试」。

### 3. 启动服务

```bash
docker compose up -d --build
```

常用运维命令：

```bash
docker compose logs -f          # 查看实时日志
docker compose down             # 停止服务
docker compose up -d --build    # 拉取更新后重建启动
```

---

## 访问 Web 看板

浏览器打开：`http://你的服务器IP:8787`

- **机票监控**：支持添加单程/往返航线、指定重点关注航班号、设置目标报警价与余票阈值
- **心仪酒店监控**：输入酒店名或关键词，点击「🔍 试搜预览」直接选准飞猪房源并自动填价
- **历史记录与导出**：每次查询自动入库，支持按监控项筛选和一键导出 `.csv`

---

## 本地直接运行（无需 Docker）

需要 Node.js 22.13+ / 24+（使用内置 `node:sqlite`，零 C++ 编译依赖）：

```bash
npm install
test -f .env || cp .env.example .env   # 填入 FLYAI_API_KEY
npm start
```

访问 `http://localhost:8787`。
