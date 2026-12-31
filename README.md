# Topaz

简体中文 | [English](README_en.md)

**[在线交互演示 →](https://topaz-demo.pages.dev)** *（100% 浏览器本地 SQLite WASM 运行，无需后端，侧边栏底部支持一键切换 `CNY` / `USD` 家庭示例账本与重置）*

Topaz 是一款可自托管、也支持离线优先的个人复式记账与固定资产折旧系统：支持可配置本位币（默认 CNY，空账本可任选任意 ISO-4217 币种）、多币种钱包、全币种卡外币暂估与账单结算、固定资产月初直线/加速折旧、房产市价估值与价格校准、房贷与长期负债、周期订阅与年付月均预算摊销、权责与现金流双重视角统计、FIRE 退休安全垫测算，以及可打印/导出 Markdown 的年度与周期财务报告。

整个应用以 Bun + Hono + SQLite + React 单进程运行，自带默认启用的访问鉴权、中英文响应式界面、离线优先 Android 客户端（支持 Topaz 服务端或端到端加密 WebDAV 同步）、纯 HTTP CLI，以及面向 AI Agent 的受保护 Streamable HTTP MCP 接口。

## 核心特性

- **严谨复式记账底座与退款冲减**：每笔流水在 SQLite（WAL 模式）内以整数最小货币单位原子记入借贷平衡分录，强制外键与整型边界校验；支持一等**消费退款（`EXPENSE_REFUND`）**，在流水项一键原路或改账户退款，直接冲减原支出分类与当月预算、不虚增收入。
- **一键校准余额、报销垫付与账单批量导入**：账户页支持按银行/信用卡/房贷/应收户当前真实余额**一键平账**（可选记入本月收支或直接调整期初权益）；支持「可报销垫付」走应收户并一键收报销回款；内置**微信支付 / 支付宝 / 通用 CSV 账单导入向导**（本地解析 UTF-8 / GB18030、智能猜分类、重复检测、逐行预览编辑、单事务原子批量落库）。
- **可配置本位币与多币种全币种卡**：默认 `CNY`，空账本可在环境变量 `TOPAZ_BASE_CURRENCY` 或**设置**页自由选择任意 ISO-4217 本位币（含 `JPY` 等零小数币种），录入首笔流水后自动锁定防漂移；支持多币种原币余额追踪、历史汇率锁定、全币种本位币卡外币暂估（含货转费率）与出账单后的 `账单结算` 对账。
- **固定资产、房产市价估值与价格校准**：设备类资产走资本开支（CapEx）并支持每月 1 日自动计提直线/加速（SYD）折旧（月中零误差）；房产、黄金等支持设为**按市价估值**（不计提月折旧），且任意固定资产均可随时**校准当前市价**（`ASSET_REVALUE`），差额走未实现损益实时更新净资产，完全不干扰当月现金流与日常消费预算。
- **房贷与长期负债（`LOAN`）**：与信用卡严格分离，不挤占流动安全垫与 FIRE 可投资净值，直接扣减总净资产并单列于资产负债表「房贷与长期负债」，支持月供拆分为本金偿还转账 + 利息支出。
- **周期订阅管理与「固定月烧」（`/subscriptions`）**：支持周/月/季/半年/年/自定义月订阅，提供到期与试用提醒、可选自动入账及刚需/非刚需标记。季度/半年/年付等跨月订阅在扣款日如实计入当月现金流并自动标记不占日常预算（`excludeFromBudget`），同时按月均等额摊入「本月预算」进度条（不与月付订阅重复统计），并与在用固定资产月折旧汇总为**固定月烧**（Fixed Monthly Burn）基线。
- **日常预算与专项偶发分离**：通过 `excludeFromBudget` 将医疗、礼金等偶发大额从月度日常预算中剥离，同时在现金流与权责报表中完整保留全量收支。
- **年度 / 周期财务报告（`/report`）**：包含净资产变动桥瀑布图、月度收支与净资产脉搏图、父子两级支出结构排行、资产负债表期初期末对比与应急月数（Runway）、固定资产折旧年鉴、一键复制/下载 Markdown 以及 A4 打印/PDF 排版。
- **退休里程碑（FIRE）、生存安全垫与消费储蓄罐（`/goals`）**：基于真实权责开销（日常支出 + 固定资产折旧）与可生息资产动态测算 Lean / 标准 / Coast / 自定义 FIRE 里程碑与复利轨迹；内置分层「生存安全垫与裁员压力测试」沙盒（活钱层、投资回撤折价层、冻结资产透明剔除、一键「停掉非刚需订阅」、裁员紧缩/N+1/副业止血测算）；支持带划拨流水的消费储蓄罐、绑定固定资产显示折旧损耗水位线，以及一键拉起 `ASSET_BUY` / `EXPENSE` 记账核销。
- **离线优先 Android 端与端到端加密同步**：手机端内置完整 SQLite WASM 引擎（正式签名 APK 发布于 [GitHub Releases](https://github.com/zfeny/topaz/releases)，支持 Obtainium 自动追更）。可纯本地离线使用，也可随时接入自建 Topaz 服务端或任意 WebDAV 网盘（客户端 **AES-256-GCM + PBKDF2-SHA256 210,000 次迭代** 加密后再上传）。
- **CLI 与 MCP 护栏**：提供纯 HTTP 命令行工具（`bin/topaz`）和 Streamable HTTP MCP 端点（`/mcp`），支持只读 `dryRun` 预览与绑定意图的一次性确认令牌。

## 界面预览

| 总览与净资产 | 年度 / 周期财务报告 |
| --- | --- |
| ![Overview](docs/screenshots/01-overview.png) | ![Financial Report](docs/screenshots/02-report.png) |

| 流水明细与 CSV 导入 / 账单结算 | 固定资产折旧与房产市价校准 |
| --- | --- |
| ![Ledger](docs/screenshots/03-ledger.png) | ![Fixed Assets Schedule](docs/screenshots/04-fixed-assets-schedule.png) |

| 退休里程碑与消费储蓄罐 | 移动端视图 |
| --- | --- |
| ![Goals & FIRE](docs/screenshots/06-goals.png) | <img src="docs/screenshots/05-mobile-overview.png" alt="Mobile Overview" width="360" /> |

## 快速开始

### 方式一：浏览器直接体验（零安装）

访问 **[https://topaz-demo.pages.dev](https://topaz-demo.pages.dev)**，浏览器本地加载完整 SQLite WASM 账本引擎与预置家庭示例数据（含自住房、房贷、家电设备、周期订阅与定投；点击侧边栏底部「演示模式」按钮可一键切换 `CNY` / `USD` 家庭账本或随时重置）。

### 方式二：Docker 镜像或 Docker Compose（推荐）

直接拉取 GitHub Container Registry 多架构（`amd64` / `arm64`）官方镜像：

```sh
docker run -d --name topaz \
  -p 127.0.0.1:10412:10412 \
  -v topaz-data:/data \
  -e TOPAZ_BASE_CURRENCY=CNY \
  -e TOPAZ_TZ_OFFSET_HOURS=8 \
  ghcr.io/zfeny/topaz:latest

docker logs topaz
```

或使用 Docker Compose 本地构建运行：

```sh
git clone https://github.com/zfeny/topaz.git
cd topaz
docker compose up -d
docker compose logs topaz
```

浏览器访问 `http://127.0.0.1:10412`。首次启动时，Topaz 会自动创建 `/data/topaz.sqlite`（权限 `0600`）、执行数据库迁移、一次性初始化默认科目，并在日志中一次性打印自动生成的访问令牌（同时持久化写入 `/data/topaz.sqlite.auth-token`，权限 `0600`）。如需固定自定义令牌或本位币，取消 `docker-compose.yml` 中 `TOPAZ_AUTH_TOKEN` / `TOPAZ_BASE_CURRENCY` 的注释即可。

### 方式三：使用 Bun 本地运行（要求 Bun 1.2+）

在精简版 Debian/Ubuntu 主机上，安装 [Bun](https://bun.sh) 前请确保已安装 `git`、`curl`、`unzip` 与 `ca-certificates`：

```sh
# Debian/Ubuntu 基础依赖（如缺失）
sudo apt-get update && sudo apt-get install -y git curl unzip ca-certificates

# 安装 Bun 并加入 PATH
curl -fsSL https://bun.sh/install | bash
export PATH="$HOME/.bun/bin:$PATH"

# 克隆仓库、构建并启动 Topaz
git clone https://github.com/zfeny/topaz.git
cd topaz
bun install --frozen-lockfile
bun run build
bun start
```

访问 `http://127.0.0.1:10412`。每次启动（以及之后每 6 小时），Topaz 会自动补齐截至当月月初的固定资产折旧，以及已到期的自动入账周期订阅。

### 方式四：Android 离线优先客户端

前往 [GitHub Releases](https://github.com/zfeny/topaz/releases) 下载正式签名的 `topaz-v*.apk`（可直接配合 [Obtainium](https://github.com/ImranR98/Obtainium) 自动更新）。安装即可离线记账，无需搭建服务器；后续随时可在**设置**页开启 Topaz 服务端或端到端加密 WebDAV 同步。

### 生产部署建议（反向代理、常驻与升级）

- **反向代理**：Topaz 仅监听纯 HTTP（`HOST=127.0.0.1`）。若前置 Nginx / Caddy / Cloudflare Tunnel 终止 TLS，请透传 `Host` 与 `X-Forwarded-Proto: https`（用于 `/mcp` 来源校验与 `Secure` Cookie）。
- **升级**：先停服并备份 SQLite（或导出 JSON 备份），拉取新镜像或源码（`git pull && bun install --frozen-lockfile && bun run build`）后重启，启动时会自动执行增量数据库迁移。

## 环境变量

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址（Docker 内默认 `0.0.0.0`） |
| `PORT` | `10412` | HTTP 监听端口 |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite 数据库文件路径（自动创建父目录） |
| `TOPAZ_BASE_CURRENCY` | `CNY` | 全新空账本的默认 ISO-4217 本位币（如 `USD`、`EUR`、`JPY`；首笔流水前也可在设置页切换） |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | 折旧、周期订阅与汇率日期切分所使用的 UTC 偏移小时数（支持小数，如 `8`、`5.5`） |
| `TOPAZ_AUTH_TOKEN` | 自动生成（`<db>.auth-token`） | 保护 Web UI、`/api/*` 与 `/mcp` 的访问令牌 |
| `TOPAZ_DISABLE_AUTH` | `false` | 仅当外层已有 Zero Trust 网关或严格本机回环隔离时可设为 `true` |
| `TOPAZ_ENABLE_MCP` | `true` | 不需要 AI Agent 接入时可设为 `false` 关闭 `/mcp` 端点 |
| `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` | `100000` | 受保护写入的金额二次确认阈值（本位币最小整数单位；`0` 关闭金额阈值，结构性意图仍需确认） |
| `FX_FEED_URL` | 公开 ExchangeRate-API 本位币汇率源 | 覆盖默认实时汇率源地址（也可直接在设置页切换在线源） |

在线汇率默认使用免费公开的 ExchangeRate-API 对应本位币源，可在**设置**页随时切换为 Frankfurter（欧洲央行）、Currency-API（jsDelivr CDN）、自定义公开/自建 URL 或纯手动离线模式。所有 API 金额均采用最小整数货币单位。**设置**页内置服务端持久化偏好（本位币、月度预算、默认付款账户、默认折旧方式、在线汇率源）、带专项/账户/分类/原币外币列的 CSV 导出，以及完整 JSON 备份与原子恢复。

## 鉴权、安全与 MCP 接入

完整安全边界与漏洞反馈说明见 [SECURITY.md](SECURITY.md)。

鉴权**默认开启**：

- **Web UI**：输入访问令牌后签发 `HttpOnly` 会话 Cookie（`topaz_session`）。
- **HTTP API & MCP**：在 `/api/*` 和 `/mcp` 请求头携带 `Authorization: Bearer <token>`（仅 `/healthz` 与 `/api/auth/*` 公开）。

配置 Streamable HTTP MCP 客户端指向 `http://127.0.0.1:10412/mcp`：

```http
POST /mcp HTTP/1.1
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json, text/event-stream
```

> **注意**：Streamable HTTP MCP 要求每次 POST 请求都必须携带 `Accept: application/json, text/event-stream` 请求头。

可用工具（`tools/list`）：`topaz_list_accounts`、`topaz_list_entries`、`topaz_post_intent`、`topaz_list_assets`、`topaz_run_depreciation`、`topaz_get_reports`、`topaz_get_goals_overview`。

### 写入护栏

- 调用 `topaz_post_intent` 或 `topaz_run_depreciation` 时可传 `dryRun: true` 进行只读预览。
- `OPENING`、`ASSET_DISPOSE`、`ASSET_REVALUE`、`INVEST_REVALUE` 始终需要二次确认；当 `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR > 0` 时，大额记账、手动汇率与外币卡实际入账同样触发确认。
- 当返回 `requiresConfirm: true` 时，需向用户核对预览，随后提交**完全一致的意图**并附带 `confirm: true` 与返回的一次性 `confirmToken`（5 分钟有效，且不带 `dryRun`）。
- 支出与购置资产意图只能提供 `amountMinor` 或 `spentCurrency` + `spentAmountMinor` 二选一，不可混传。

## CLI 命令行

在服务端运行且 Bun 位于 `PATH` 时，可使用 `./bin/topaz`（纯 HTTP 通信，不直连 SQLite）：

```sh
export PATH="$PWD/bin:$PATH"
export TOPAZ_AUTH_TOKEN_FILE="$PWD/topaz.sqlite.auth-token"

topaz --help
topaz post --help
topaz health --json
topaz accounts --json
topaz entries --account cash --q lunch --limit 10 --json
topaz report cashflow --from 2026-01-01 --to 2026-12-31 --json
topaz goals --json
topaz depreciate --dry-run --json
topaz export --out snapshot.json
topaz restore --in snapshot.json --confirm

# 通过 stdin 预览记一笔支出
echo '{"type":"EXPENSE","entryDate":"2026-12-27","description":"Lunch","paymentAccountId":"cash","expenseAccountId":"expense-01","amountMinor":3500}' \
  | topaz post --stdin --dry-run --json
```

若使用 Docker Compose 运行，可在容器内直接调用 CLI（自动生成的令牌位于 `/data/topaz.sqlite.auth-token`）：

```sh
docker compose exec -e TOPAZ_AUTH_TOKEN_FILE=/data/topaz.sqlite.auth-token topaz ./bin/topaz health --json
```

服务地址按 `--url` → `TOPAZ_URL` → `http://127.0.0.1:${PORT:-10412}` 解析；凭据按 `--token` → `TOPAZ_AUTH_TOKEN` → `--token-file` → `TOPAZ_AUTH_TOKEN_FILE` → `~/.config/topaz/cli.env` 解析。

退出码：`0` 成功（含预览）、`1` 配置/网络/API 失败、`2` 用法错误、`4` 需要二次确认（stdout 输出完整预览与 `confirmToken`）。

## 备份与恢复

- **JSON 备份与恢复**：可通过 **设置 → 导出 JSON 备份** 或 `topaz export --out snapshot.json` 导出完整快照，再通过 **设置 → 从 JSON 备份恢复** 或 `topaz restore --in snapshot.json --confirm` 原子覆盖恢复。
- **SQLite 冷备**：停服后直接复制 `topaz.sqlite`（如存在 `-wal` / `-shm` 一并复制）。

## 从 ezBookkeeping 迁移

仓库内置迁移脚本，可将现有 ezBookkeeping SQLite 数据库导入 Topaz：

```sh
bun run scripts/migrate-ezbk.ts --source /path/to/ezbookkeeping.db --target /path/to/topaz.sqlite
```

## 开发与校验

```sh
bun run tsc --noEmit && bun run build && bun run build:demo && bun run build:mobile && bun test
```

## 开源协议

[MIT](LICENSE)
