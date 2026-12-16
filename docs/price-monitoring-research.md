# TripPulse 价格监控调研

2026-12-16 · 以国际往返机票为主，兼顾酒店。以下为调研和设计建议，尚未改动线上监控。

**建议默认按往返票选去程和返程，同时保留分开买两张单程的入口。** 只有从携程取得同一个组合的价格，才能发“携程降价”通知。其他来源降价时可引导去携程核价，通知里写明报价平台。

## 目前能查到什么

| 入口 | 实际行为 | 影响 |
| --- | --- | --- |
| [定时查价](../src/monitor.js) | 机票和酒店均走 FlyAI。 | 现在的历史和报警来自飞猪。 |
| [普通往返](../src/server.js#L142-L160) | API 最多返回价格排序后的前 20 条方案。[前端](../public/app.js#L640-L650)把各段航班号去重后拼成一串。 | 同一去程下更贵的返程可能被截掉。航班号丢失去返分组。 |
| [自由组合](../src/flyai.js#L195-L266) | 分别查两个单程，合计价格并保留两条预订链接。 | 可以跨航司搭配，价格对应分开购买，不能当作平台的往返套票价。 |
| [Google Flights](../src/serpapi.js#L71-L148) | 仅手动比价，未保留选返程所需的 `departure_token`。[组合模式下](../public/app.js#L690-L700)查询只带去程日期。 | 当前不能用它核对某对指定去返航班。 |

## 携程与多平台监控

| GitHub 项目及一手依据 | 可以借鉴 | 使用边界 |
| --- | --- | --- |
| [jmin51/flight-price-comparison](https://github.com/jmin51/flight-price-comparison) · [携程核价代码](https://github.com/jmin51/flight-price-comparison/blob/main/flightwatch/sources/ctrip.py#L132-L203) | 进入往返搜索，选定去程后再读返程列表和组合含税价。将初筛和实际核价分开。 | 作者针对特定航线和卡塔尔航空编写，返程未命中时有取其他航司最低价的分支。指定组合必须保留未命中状态。 |
| [yangka1212/JiPiao](https://github.com/yangka1212/JiPiao) · [比价和提醒](https://github.com/yangka1212/JiPiao/blob/master/core/alerter.py#L35-L106) | 同日多渠道并排报价，按降幅控制重复提醒。 | 同航线最低价未必对应同一班次。应先匹配航段和舱等，再比较。 |
| [icecode03/flight-watch](https://github.com/icecode03/flight-watch/blob/main/watch.py#L50-L80) | 价格历史与提醒键都包含来源。 | [低价日历](https://github.com/icecode03/flight-watch)适合找日期，不足以确认某个航班组合。 |
| [dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring/blob/main/core/pulse.py#L74-L118) | 逐渠道记录每轮返回条数和耗时。 | 看板还应单列最后成功时间和失败原因，避免把渠道故障解释成售罄。 |
| [Cain2501/hotel-price-monitor](https://github.com/Cain2501/hotel-price-monitor) · [浏览器工作流](https://github.com/Cain2501/hotel-price-monitor/blob/main/scripts/monitor-full.py#L87-L115) | 酒店和房型分层，展开所有房型后再核对。 | 该函数只列出浏览器步骤并返回空房型列表，不能直接拿来当自动采集器。 |

**携程可用性。** [携程机票分销合作页](https://pages.ctrip.com/commerce/promote/201503/flight/jpjc/)列有渠道 API 对接，未确认个人自托管项目可直接获得国际往返报价权限，也未验证其价格与 App 会员到手价一致。[票价哨兵](https://github.com/tangtaizong666/ticket-price-sentinel)提供了本机登录、失效后提示重登的思路，范围是国内单程。

本次用独立未登录的 Chrome 访问[长沙往返巴厘岛示例](https://flights.ctrip.com/online/list/round-csx-dps?depdate=2027-04-10_2027-04-18&cabin=y_s&adult=1&child=0&infant=0)，返回 HTTP 432，未取得行程或价格。仅代表这次环境的结果。未使用个人登录态，未测试服务器或手机 App。

**接入顺序。** 先提供携程同航线、同日期核价入口和可复制的完整航班号，实际跳转后核对城市与日期。再验证获授权的报价接口，或在用户控制的本机浏览器中读取可见报价。登录过期或需验证时暂停该来源并提示用户。仅回传结构化报价，避免把个人会话同步到看板。国际往返组合跨多轮与携程页面核对通过后，再打开该来源的自动提醒。

## 去返程应该怎样选

1. **搜往返**　返回完整行程的渠道先按去程所有航段分组，再对去程分页。每组显示起降日期和时间、中转地、总时长、可选返程数与“往返 ¥… 起”。若上游只给了部分结果，明确显示“当前返回的组合”。
2. **固定去程，选返程**　顶部保留已选去程。返程卡片展示完整航段、跨日到达标记、行李和退改条件（如有）、往返总价、相对同一去程最低组合的差额。切换去程、日期或舱等时清空无效选择。没有兼容返程时可主动切换到“两张单程”。
3. **设监控**　默认锁定这对航班。也允许固定去程，勾选多个可接受的返程，按其中最低的有效总价报警并标明命中哪一组。两张单程模式允许分别选航司，保留分项价格和预订入口。不同出票方式分开比较。
4. **核价与提醒**　每轮用方向、机场、当地出发日和有序完整航班号重新匹配，检查所有中转航段。历史按平台、行程、购票方式和可比条件分开。价格币种、人数、税费口径不明确时单独展示。查询受阻、未匹配、已售罄分别记录。旧成功价带时间，不冒充新价。

**交互示例，以下金额为演示数据。** 同一去程 A 的最低往返报价为 ¥2,300。

| 用户选项 | 页面显示 | 监控时采用的报价 |
| --- | --- | --- |
| 去程 A + 返程 B | 往返 ¥2,300 · 最低 | A+B 的完整报价 |
| 去程 A + 返程 C | 往返 ¥2,480 · 加 ¥180 | A+C 的完整报价，B 降价不触发 |
| 去程 A + 返程 D，仅分开出售 | 两张单程 ¥1,100 + ¥1,060 | 分开买合计 ¥2,160，另列两张票的条件 |

**已经具备的接口能力。** [SerpApi 官方文档](https://serpapi.com/google-flights-api)说明可以用去程结果的 `departure_token` 查询兼容返程。适合先做点选后查询，避免逐一展开所有去程。保存长期监控时保留行程本身，每次重新搜索取新令牌。飞猪可先用 [FlyAI 解析出的 journeys](../src/flyai.js#L127-L177) 在现有往返结果内分组。两种渠道均不能代表携程售价。

## 另外两个开源实现

以下两个项目仅核对 README 和源码，链接固定到所查版本。

**建议先防止错价，再做通知去重。** 指定航班或酒店未命中时记 `empty`，不以其他低价替代。保留每轮查询历史，只对通知去重。

### 机票 · [pavlo-kashko/flight-fare-tracker](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/README.md)（[MIT](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/LICENSE)）

- **航线与返程**　优先解析完整往返报价。只有去程时，按机场、日期和航司筛选，用该去程的 `departure_token` 查询可配返程，再校验反向航线和返程日期。[配对逻辑](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/fare_tracker.py#L198-L249)会在返程缺价时回用去程结果价。[分步解析](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/fare_tracker.py#L292-L334)只读首段，[返查次数有上限](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/fare_tracker.py#L347-L360)，不能保证覆盖全部中转组合或指定返程。
- **通知去重**　目标价、绝对降幅或百分比降幅任一满足即可触发。用价格和去返起飞时间对比 SQLite 中唯一的 `last_alert_key`。多条航线共库会相互覆盖，未配置渠道时也会写键。[触发与写入](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/fare_tracker.py#L748-L774) · [渠道处理](https://github.com/pavlo-kashko/flight-fare-tracker/blob/f5e7399667252211542097218070f2b5ae6fc2d9/fare_tracker.py#L786-L802)
- **匹配验收**　[预览选票](../public/app.js#L640-L650)和[定时匹配](../src/flyai.js#L180-L235)应共用按方向排列的完整航段。锁定 `CA123` 时，`CA1234`、多出一段中转或方向相反的组合都不能命中。只锁返程时，去程可取兼容方案中的最低价。

### 酒店 · [Roko122/hotel-price-follower](https://github.com/Roko122/hotel-price-follower/blob/0b056de956c8375e9ef31d59c058f4e9147a337e/README.md#L12-L31)（[MIT](https://github.com/Roko122/hotel-price-follower/blob/0b056de956c8375e9ef31d59c058f4e9147a337e/LICENSE)）

- **房型与历史**　[定时任务](https://github.com/Roko122/hotel-price-follower/blob/0b056de956c8375e9ef31d59c058f4e9147a337e/backend/src/main/java/com/roko/hotelpricefollower/service/ScrapeTaskSchedulerService.java#L15-L18)启动抓取。[解析器](https://github.com/Roko122/hotel-price-follower/blob/0b056de956c8375e9ef31d59c058f4e9147a337e/backend/src/main/java/com/roko/hotelpricefollower/scraper/parser/RoomPriceParser.java#L28-L76)按房名收集价格，单独标记售罄。[存储与汇总](https://github.com/Roko122/hotel-price-follower/blob/0b056de956c8375e9ef31d59c058f4e9147a337e/backend/src/main/java/com/roko/hotelpricefollower/service/RoomPriceService.java#L44-L120)在酒店内按房型文本复用或新建记录，再按房型、查询配置和出发日汇总最新价、30 天最低价和历史最低价。
- **局限**　房型改名会拆分历史，同页同名行可能相互覆盖。含早、可退等条件没有独立参与房名匹配，无法据此保证同一预订条件下的比较。
- **TripPulse 匹配**　[当前酒店搜索](../src/flyai.js#L318-L359)已有 `shId`，监控仍按店名双向包含，失败取首个有效价。建议先保存并严格匹配所选 `shId`。目前解析结果只支持酒店级报价。待能取得房型明细，再按房型 ID、入住退房日、人数、餐食、退改和币种分组比较每晚价，售罄单列。

### TripPulse 通知建议

[机票](../src/monitor.js#L110-L132)与[酒店](../src/monitor.js#L211-L233)当前记录 Bark 结果后都会更新冷却。建议按 `watch_type + watch_id + 触发原因` 分开记录最近一次成功通知的航段或房型、价格及相关余票。相同事件不重复推送，进一步降价、余票减少或退出后重新达标可再提醒。发送失败保留日志并限次重试，未配置时跳过，均不占用成功冷却。
