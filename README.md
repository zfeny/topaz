# Topaz

简体中文 | [English](README_en.md)

**不仅记流水，更算清你的「固定月烧」与「裁员安全垫」**——一款离线优先、可自托管的个人复式记账与固定资产折旧系统。

> **[在线交互演示 →](https://topaz-demo.pages.dev)**（纯浏览器本地 SQLite WASM 运行，无需安装注册，内置中国家庭示例账本，侧边栏底部可切换 `CNY` / `USD` 或重置）
>
> **[下载 Android 客户端（约 2 MB）→](https://github.com/zfeny/topaz/releases)**（无需自建服务器，装上即可纯离线记账，可选端到端加密 WebDAV 或自托管同步）

## 界面预览

| 总览与净资产 | 年度 / 周期财务报告 |
| --- | --- |
| ![Overview](docs/screenshots/01-overview.png) | ![Financial Report](docs/screenshots/02-report.png) |

| 流水明细与 CSV 导入 / 账单结算 | 固定资产折旧与房产市价校准 |
| --- | --- |
| ![Ledger](docs/screenshots/03-ledger.png) | ![Fixed Assets Schedule](docs/screenshots/04-fixed-assets-schedule.png) |

| 退休里程碑、安全垫与储蓄罐 | 移动端视图 |
| --- | --- |
| ![Goals & FIRE](docs/screenshots/06-goals.png) | <img src="docs/screenshots/05-mobile-overview.png" alt="Mobile Overview" width="360" /> |

## 核心特点

- **真实生活成本与固定月烧**：数码/家电走资本开支，每月 1 日自动计提直线或加速折旧；房产、黄金等支持按市价随时校准（`ASSET_REVALUE`）而不干扰月度现金流；年付/季付订阅自动按月均摊入日常预算，与资产折旧合并算出真实的**固定月烧**。
- **生存安全垫压测与 FIRE 里程碑（`/goals`）**：基于真实权责开销与可生息资产测算 Lean / 标准 / Coast FIRE；内置裁员压力测试沙盒（区分活钱层与回撤折价后的投资层、剔除冻结资产、一键测算停掉非刚需订阅 / N+1 / 副业止血），并提供带折旧损耗水位线的消费储蓄罐。
- **解决日常记账最烦的几件事**：支持微信支付 / 支付宝 / 通用 CSV 本地导入（自动识别 UTF-8 / GB18030、猜分类、去重与逐行预览）；一等**消费退款**直接冲减原分类与预算、不虚增收入；支持按真实余额**一键平账**与「可报销垫付 → 回款」闭环；专项偶发开支与日常预算分离。
- **严谨复式底座、多币种与房贷**：SQLite（WAL 模式）整数最小货币单位原子记账；空账本自由选择任意 ISO-4217 本位币（默认 `CNY`），支持多币种钱包、全币种卡外币暂估与账单结算；房贷/长期负债（`LOAN`）单列并支持月供本息拆分，不挤占流动安全垫。
- **零服务器可用，也适合极客自托管**：Android 端内置完整 SQLite WASM 引擎，纯离线可用，亦可接任意 WebDAV 网盘（客户端 **AES-256-GCM + PBKDF2-SHA256 210k** 加密同步）或自建服务端；服务端为单进程 Bun + Hono + SQLite，带年度/周期财报导出（Markdown / PDF）、纯 HTTP CLI 与带二次确认护栏的 AI Agent MCP 接口。

## 快速开始

### 1. 浏览器秒试（零安装）

直接打开 **[https://topaz-demo.pages.dev](https://topaz-demo.pages.dev)**。数据完全在浏览器本地运行，点击侧边栏底部「演示模式」按钮可随时切换 `CNY` / `USD` 家庭示例或重置。

### 2. Android 离线客户端（无需服务器）

前往 [GitHub Releases](https://github.com/zfeny/topaz/releases) 下载正式签名的 `topaz-v*.apk`（约 2 MB，支持 [Obtainium](https://github.com/ImranR98/Obtainium) 自动追更）。安装即可离线记账，后续随时在**设置**页开启 WebDAV 端到端加密同步或连接自建服务端。

> 注：目前提供 Web 与 Android 离线客户端，暂无 iOS 原生应用（iPhone 用户可通过自托管 Web 端配合浏览器主屏幕访问）。

### 3. Docker 自托管（推荐服务端方式）

直接拉取 GitHub Container Registry 多架构（`amd64` / `arm64`）镜像：

```sh
docker run -d --name topaz \
  -p 127.0.0.1:10412:10412 \
  -v topaz-data:/data \
  -e TOPAZ_BASE_CURRENCY=CNY \
  -e TOPAZ_TZ_OFFSET_HOURS=8 \
  ghcr.io/zfeny/topaz:latest

docker logs topaz
```

或使用 Docker Compose：

```sh
git clone https://github.com/zfeny/topaz.git && cd topaz
docker compose up -d && docker compose logs topaz
```

打开 `http://127.0.0.1:10412`。首次启动会自动初始化 `/data/topaz.sqlite`（`0600`）并在日志中打印自动生成的访问令牌（持久化于 `/data/topaz.sqlite.auth-token`）。

<details>
<summary><b>方式 4：使用 Bun（1.2+）源码本地运行与生产反代建议</b></summary>

```sh
# Debian/Ubuntu 基础依赖（如缺失）
sudo apt-get update && sudo apt-get install -y git curl unzip ca-certificates

# 安装 Bun 并构建运行
curl -fsSL https://bun.sh/install | bash
export PATH="$HOME/.bun/bin:$PATH"
git clone https://github.com/zfeny/topaz.git && cd topaz
bun install --frozen-lockfile && bun run build && bun start
```

- **反向代理**：Topaz 默认仅监听纯 HTTP（`127.0.0.1:10412`）。前置 Nginx / Caddy / Cloudflare Tunnel 终止 TLS 时，请透传 `Host` 与 `X-Forwarded-Proto: https`。
- **升级**：停服备份 SQLite（或导出 JSON），拉取新镜像或源码重启，数据库迁移会自动执行。

</details>

## 进阶配置与工具（可选）

<details>
<summary><b>环境变量与汇率源说明</b></summary>

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址（Docker 内默认 `0.0.0.0`） |
| `PORT` | `10412` | HTTP 监听端口 |
| `TOPAZ_DB` | `topaz.sqlite` | SQLite 数据库路径（自动建目录） |
| `TOPAZ_BASE_CURRENCY` | `CNY` | 全新空账本默认本位币（首笔流水前亦可在设置页修改） |
| `TOPAZ_TZ_OFFSET_HOURS` | `0` | 折旧、订阅与汇率日期切分的 UTC 偏移小时数（如 `8`） |
| `TOPAZ_AUTH_TOKEN` | 自动生成 | 保护 Web UI、`/api/*` 与 `/mcp` 的访问令牌 |
| `TOPAZ_DISABLE_AUTH` | `false` | 仅外层已有 Zero Trust 网关或严格本机回环隔离时可设为 `true` |
| `TOPAZ_ENABLE_MCP` | `true` | 不需要 AI Agent 接入时设为 `false` 关闭 `/mcp` |
| `TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR` | `100000` | MCP 写入二次确认阈值（本位币最小整数单位，`0` 关闭金额阈值） |
| `FX_FEED_URL` | ExchangeRate-API | 覆盖默认汇率源（亦可在设置页切换 Frankfurter / Currency-API / 自定义 / 离线） |

</details>

<details>
<summary><b>AI Agent 接入（Streamable HTTP MCP）与写入护栏</b></summary>

完整安全边界见 [SECURITY.md](SECURITY.md)。鉴权默认开启：Web UI 签发 `HttpOnly` Cookie，`/api/*` 与 `/mcp` 使用 `Authorization: Bearer <token>`。

MCP 端点：`POST http://127.0.0.1:10412/mcp`（需携带 `Accept: application/json, text/event-stream`）。

可用工具：`topaz_list_accounts`、`topaz_list_entries`、`topaz_post_intent`、`topaz_list_assets`、`topaz_run_depreciation`、`topaz_get_reports`、`topaz_get_goals_overview`。

- `topaz_post_intent` / `topaz_run_depreciation` 支持 `dryRun: true` 只读预览。
- `OPENING`、`ASSET_DISPOSE`、`ASSET_REVALUE`、`INVEST_REVALUE` 及超阈值写入返回 `requiresConfirm: true` 与一次性 `confirmToken`（5 分钟有效），核对后携带 `confirm: true` 与令牌提交方可落库。

</details>

<details>
<summary><b>CLI 命令行、备份恢复与 ezBookkeeping 迁移</b></summary>

**纯 HTTP CLI（`./bin/topaz`）**：

```sh
export PATH="$PWD/bin:$PATH"
export TOPAZ_AUTH_TOKEN_FILE="$PWD/topaz.sqlite.auth-token"

topaz health --json
topaz accounts --json
topaz entries --account cash --q lunch --limit 10 --json
topaz report cashflow --from 2026-01-01 --to 2026-12-31 --json
topaz goals --json
topaz export --out snapshot.json
topaz restore --in snapshot.json --confirm

# 通过 stdin 预览记一笔支出
echo '{"type":"EXPENSE","entryDate":"2026-12-27","description":"Lunch","paymentAccountId":"cash","expenseAccountId":"expense-01","amountMinor":3500}' \
  | topaz post --stdin --dry-run --json
```

Docker 环境可在容器内执行：`docker compose exec -e TOPAZ_AUTH_TOKEN_FILE=/data/topaz.sqlite.auth-token topaz ./bin/topaz health --json`。退出码：`0` 成功，`1` 配置/网络/API 失败，`2` 用法错误，`4` 需要二次确认。

**备份与恢复**：支持**设置 → 导出/恢复 JSON 备份**、CLI `export/restore`，或停服直接复制 `topaz.sqlite`（连同 `-wal`/`-shm`）。

**从 ezBookkeeping 迁移**：

```sh
bun run scripts/migrate-ezbk.ts --source /path/to/ezbookkeeping.db --target /path/to/topaz.sqlite
```

**开发与校验**：

```sh
bun run tsc --noEmit && bun run build && bun run build:demo && bun run build:mobile && bun test
```

</details>

## 开源协议

[MIT](LICENSE)
