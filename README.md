# TripPulse

轻量、自托管的 **机酒价格自动监控服务**（Docker + 携程网页 / FlyAI 实时数据 + SQLite 历史记录 + Web 走势看板 + Bark 推送）。

- **定时自动巡检**：默认每 30 分钟查一次，支持在网页看板里随时热修改 Cron 表达式
- **完整历史留档**：每一次查询的价格、余票、匹配航班/房源全部存入 SQLite（`./data/tracker.db`），支持一键导出 CSV
- **内置 Web 走势看板**：自带 SVG 价格折线图、Top 报价展开、酒店「试搜预览」精准添加、Bark 报警日志
- **Bark 智能推送**：跌破目标价 / 创历史新低 / 余票告急立即推到手机，点通知直达预订链接，自带同价冷却防刷屏

---

## 携程选票与查价

1. 点击「添加机票监控」，默认使用携程。已有飞猪任务也可直接点「添加携程监控」，带入城市、日期和阈值，原任务不变。
2. 选择「往返票」，搜索并选中去程。可按航班号、航司或中转地筛选，按价格、出发时间或直飞优先排序。勾选一个或多个可接受的返程，检查目标价后保存。查询失败时可用「重试返程」保留去程，或点「更换去程」重新选择。没有合适的组合时可改为「两张单程」，分开选择、分别购买。
3. 监控以选中组合中的最低有效价为准。普通往返用平台返回的组合总价，两张单程才相加。修改航班组合会重新统计最低价，旧记录保留在历史和 CSV。每个监控项只记一个平台，跨平台可分开添加。
4. 「携程核价」打开同航线和日期的搜索页面。携程使用独立浏览器读取 1 位成人的网页列表起价，默认匿名，扫码后使用服务器上保存的携程登录状态，会员优惠、行李、税费和最终结算价以预订页面为准。未识别的城市可填三字码。网页分批返回结果，未必覆盖全部航班。遇登录、验证、超时或航班改时请重新核对，不会用其他航班或平台的报价替代。
5. Google Flights 仅供手动比价。配置 SerpApi 后可点选有可用令牌的去程查看返程，分步请求可能消耗额外调用额度。

### 携程扫码登录

在「设置 & Bark → 携程账号 → 管理登录」点击「扫码登录」，用携程 App 扫码并确认。也可以从选票时的登录提示打开，完成后关闭账号弹窗，重新搜索。二维码过期可重新获取。请保持弹窗开启，直至验证完成。若携程另行要求安全验证，请在携程端核对，TripPulse 无法代为验证。

- 登录状态供这台服务器上的预览与定时查价共用。「检查登录状态」会访问携程个人中心。「退出登录」清除服务器保存的会话，恢复匿名查询。若要撤销已授权设备，请同时在携程 App 中管理。
- 确认会话失效后暂停请求携程，保留原监控和历史。启用的携程监控在下次查价时通过已配置的 Bark 提醒，成功后同一次失效不再重复通知。重新扫码后可继续查价。查不到价格不代表售罄。
- 会话以明文保存于挂载目录 `data/ctrip/session.json`，文件权限为 0600。请像保护密码一样保护此目录和备份。允许访问看板的账号都能管理会话。远程访问前请配置 HTTPS 和看板认证。

Docker 镜像含 Chromium、Xvfb 和中文字体，使用本仓库的 Compose 设置运行。直接运行请先安装 Google Chrome，或通过 `CTRIP_BROWSER_PATH` 指定浏览器可执行文件。默认需要图形环境，Linux 无桌面可用 `xvfb-run -a npm start`。运行 `npm test` 可离线检查匹配、计价和数据库升级。未配置看板认证时仅限可信网络使用。

## 使用 Authelia 保护看板

应用使用 [Authelia AuthRequest](https://www.authelia.com/integration/proxies/nginx/) 核验已有登录会话。无需创建 OIDC 客户端。反向代理需要保留原始 Host（含非标准端口），用实际的访问协议设置 `X-Forwarded-Proto`。看板域名必须在 {{PERSON_fcc7kqw}} 会话 Cookie 的范围内，并配置对应的访问规则。

在部署目录的 `.env` 中按实际环境设置以下四项，修改后用 `docker compose up -d` 更新容器环境。

```env
AUTHELIA_AUTHZ_URL=http://authelia:9091/api/authz/auth-request
AUTHELIA_PORTAL_URL=https://auth.example.com
AUTHELIA_ORIGINS=https://trip.example.com,https://trip.example.com:8443
AUTHELIA_USERS=owner
```

- 授权接口必须能从容器访问。只在受信的内部网络使用 HTTP，跨主机请用 HTTPS。自定义 Cookie 名称时同步配置 `AUTHELIA_COOKIE_NAME`。
- 入口和账号可分别用逗号分隔。账号按 Authelia 返回的用户名精确匹配，所有获准账号共用一套监控和设置。不要将应用设成绕过认证。
- 直连 IP 的首页跳转至首个 HTTPS 入口。域名首页在未登录时跳转认证门户，API 和静态文件未登录返回 401，无权访问返回 403，认证服务异常返回 503。写操作还会检查同源。后台定时任务不依赖浏览器登录。
- 四项都未配置时不启用认证，缺项时拒绝启动。看板登录与携程扫码登录互相独立。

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

开启认证后请使用配置的 HTTPS 域名。未开启认证的内网测试可访问 `http://你的服务器IP:8787`。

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
