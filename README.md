# TripPulse

轻量、自托管的 **机酒价格自动监控服务**（Docker + FlyAI 实时数据 + SQLite 历史记录 + Web 走势看板 + Bark 推送）。

- **定时自动巡检**：默认每 30 分钟查一次，支持在网页看板里随时热修改 Cron 表达式
- **完整历史留档**：每一次查询的价格、余票、匹配航班/房源全部存入 SQLite（`./data/tracker.db`），支持一键导出 CSV
- **内置 Web 走势看板**：自带 SVG 价格折线图、Top 报价展开、酒店「试搜预览」精准添加、Bark 报警日志
- **Bark 智能推送**：跌破目标价 / 创历史新低 / 余票告急立即推到手机，点通知直达预订链接，自带同价冷却防刷屏

---

## 快速部署（Docker）

### 1. 克隆仓库到服务器

```bash
git clone https://github.com/coobin/trip-pulse.git
cd trip-pulse
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

编辑 `.env`，填入你的飞猪官方 FlyAI Key（获取地址：https://flyai.open.fliggy.com/ ）和 Bark 推送地址：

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
cp .env.example .env   # 填入 FLYAI_API_KEY
npm start
```

访问 `http://localhost:8787`。
