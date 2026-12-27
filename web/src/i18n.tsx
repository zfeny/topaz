import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, today, type Account } from "./data";

export type Locale = "en" | "zh-CN";
export const DISPLAY_CURRENCIES = [
  { code: "CNY", symbol: "¥", name: "Chinese yuan" },
  { code: "USD", symbol: "$", name: "US dollar" },
  { code: "THB", symbol: "฿", name: "Thai baht" },
  { code: "IDR", symbol: "Rp", name: "Indonesian rupiah" },
  { code: "SGD", symbol: "S$", name: "Singapore dollar" },
  { code: "EUR", symbol: "€", name: "Euro" },
  { code: "HKD", symbol: "HK$", name: "Hong Kong dollar" },
  { code: "JPY", symbol: "¥", name: "Japanese yen" },
  { code: "GBP", symbol: "£", name: "British pound" },
] as const;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number]["code"];
type FxQuote = { currency: DisplayCurrency; date: string; rate: number };
export type Label = string;
export type Notice =
  | "Budget saved."
  | "Preferences saved."
  | "Backup restored."
  | "Account created."
  | "Account updated."
  | "Account deleted."
  | "Category created."
  | "Category updated."
  | "Category deleted."
  | "Entry saved."
  | "Edit entry"
  | "Save changes"
  | "Delete"
  | "Confirm delete"
  | "Entry updated."
  | "Entry deleted."
  | "Entry settled."
  | "Budget flag updated."
  | "Asset sale recorded."
  | "Report copied to clipboard."
  | "Markdown downloaded."
  | { entriesPosted: number };

const zhCN: Record<string, string> = {
  // Navigation & shell
  Workspace: "工作台",
  Overview: "总览",
  Ledger: "流水",
  Transactions: "流水明细",
  Accounts: "账户",
  "Quick entry": "记一笔",
  "Add entry": "记一笔",
  Statistics: "统计",
  Settings: "设置",
  "Mobile navigation": "底部导航",
  "Main navigation": "主导航",
  "Reporting month": "统计月份",
  "Previous month": "上个月",
  "Next month": "下个月",
  "Previous year": "上一年",
  "Next year": "下一年",
  "Back to this month": "回到本月",
  "Base currency · CNY": "本位币 · CNY",
  "Display currency": "显示币种",
  "Display · {value}": "折算 · {value}",
  "Loading FX…": "正在获取汇率…",
  "FX unavailable": "汇率暂不可用",
  "Chinese yuan": "人民币",
  "US dollar": "美元",
  "Thai baht": "泰铢",
  "Indonesian rupiah": "印尼盾",
  "Singapore dollar": "新加坡元",
  Euro: "欧元",
  "Hong Kong dollar": "港元",
  "Japanese yen": "日元",
  "British pound": "英镑",
  "Dismiss message": "关闭提示",
  "Close dialog": "关闭弹窗",
  "Loading accounts…": "正在加载账户…",
  "Loading transactions…": "正在加载流水…",
  "Updating…": "更新中…",

  // Transactions & Ledger
  "Monthly cashflow spend": "本月现金支出",
  "{value} over budget": "已超预算 {value}",
  "{value} remaining": "剩余预算 {value}",
  "Journal entries": "记账流水",
  "Recent activity": "近期动态",
  "View all": "查看全部",
  "Search this month…": "搜索本月流水…",
  "Search all history": "在全部历史流水中搜索",
  "Showing history matches": "正在显示全历史搜索结果",
  "Load more": "加载更多",
  "Back to monthly view": "返回月度视图",
  "No matching transactions": "没有匹配的流水",
  "Try adjusting your search or filters.": "换个关键词或筛选条件试试。",
  "Assets & other": "资产与调整",
  "Pending settlement": "待结算",
  "Pending ({value})": "待结算 ({value})",
  Category: "分类",
  Months: "月份",
  "1 entry": "1 笔",
  "{value} entries": "{value} 笔",
  "No entries this month": "本月暂无流水",
  "Your recorded transactions will appear here.": "记一笔后，流水明细会显示在这里。",
  "No transactions recorded for this month": "本月暂无流水记录",
  "Journal postings · CNY": "复式分录 · 人民币（账面）",
  Edit: "编辑",
  "Edit entry": "编辑流水",
  "Save changes": "保存修改",
  Delete: "删除",
  "Confirm delete": "确认删除",
  Account: "科目",
  Debit: "借方",
  Credit: "贷方",
  "locked rate": "锁定汇率",
  Estimated: "暂估",
  "Settle CNY": "账单结算",
  "Confirm settlement": "确认结算",
  "Bank statement amount (CNY)": "银行实际入账金额（CNY）",
  "{value} depreciation": "{value} 折旧",

  // Intent names & Entry form
  Expense: "支出",
  Income: "收入",
  Transfer: "转账",
  "Asset purchase": "购入资产",
  "Asset sale": "处置资产",
  Depreciation: "折旧",
  "Depreciation (MTD)": "本月折旧（截至今日）",
  "Investment update": "投资估值",
  "Opening balance": "期初建账",
  "Entry type": "记账类型",
  "More types": "进阶类型",
  "Buy Asset": "购入资产",
  "Revalue Invest": "投资估值",
  Opening: "期初建账",
  "No eligible accounts": "暂无可用账户",
  "No eligible categories": "暂无可用分类",
  "Spend currency": "消费币种",
  "Foreign currency spend": "刷外币消费（人民币卡入账）",
  "Currency changed to {value}. Please verify the amount.": "计价币种已切换为 {value}，请确认上方金额无误。",
  "Save & add another": "保存并再记一笔",
  "Toggle sign": "切换正负号",
  "Credit cards: enter a positive opening balance for existing debt.": "信用卡期初请填正数表示欠款，负数表示溢缴款。",
  "Archived account cannot be reposted; pick an active account.": "原账户或分类已归档，无法重新入账，请改选活跃账户。",
  "Exchange rate ({value} to CNY)": "汇率（{value} 兑人民币）",
  "Destination rate ({value} to CNY)": "转入账户汇率（{value} 兑人民币）",
  Automatic: "自动查询",
  Amount: "金额",
  Date: "日期",
  Description: "备注",
  "(optional)": "（选填）",
  "e.g. Laptop": "例如：MacBook Pro",
  "Looking up exchange rate…": "正在查询汇率…",
  "Estimated {value} CNY": "约合 {value} CNY",
  "Evenly over time": "直线折旧（每月均摊）",
  "More in the early months": "加速折旧（年数总和法）",
  "How it loses value": "折旧方式",
  "Expected use (months)": "预计使用月数",
  "Expected resale value (CNY)": "预计残值（CNY）",
  "Purchase price": "购入价格",
  "Starting balance for": "期初建账对象",
  "An account": "资金/投资账户",
  "An existing asset": "已有固定资产",
  "Asset name": "资产名称",
  "Original purchase date": "原购入日期",

  // Accounts & Assets
  "Net Worth": "净资产",
  "Net worth": "净资产",
  "Net worth as of {value}": "净资产截至 {value}",
  "As of {value}": "截至 {value}",
  "Account balances reflect all dates": "账户余额为全日期当前余额",
  "Other assets": "其他资产（非流动/应收）",
  Total: "总计",
  Liquid: "流动净资产",
  Invest: "投资净值",
  Fixed: "固定资产",
  "Liquid net worth": "流动净资产",
  "Investment net": "投资净值",
  "Fixed assets net": "固定资产净值",
  "Cash, bank balances & credit": "现金、银行卡与信用卡净额",
  "Investments at booked value": "按账面价值计价",
  "After posted depreciation": "已扣除累计折旧",
  "Account directory": "账户目录",
  "Account categories": "账户分类",
  "Account balances": "账户余额",
  "Financial accounts": "资金账户",
  "Fixed assets": "固定资产",
  "Show archived": "显示已归档",
  "Hide zero balances": "隐藏零余额",
  "{value} zero-balance accounts hidden": "已隐藏 {value} 个零余额账户",
  "Filter options": "筛选选项",
  "Select a pocket to manage": "选择具体子账户以查看或操作",
  "Add Card / Account": "新增账户/卡片",
  "Add Asset": "新增资产",
  "Buy asset": "购入资产",
  Balance: "余额",
  All: "全部",
  "All financial": "全部资金账户",
  Archived: "已归档",
  "Non-liquid": "非流动",
  "Include in liquid net worth": "计入流动净资产",
  "All accounts": "全部账户",
  "All dates": "全部日期",
  "Back to {value}": "返回{value}",
  "Account balance": "账户余额",
  "Booked CNY equivalent": "账面折合 CNY",
  "No visible accounts": "暂无可见账户",
  "No transactions in this account": "该账户暂无流水",
  Transaction: "交易内容",
  Revalue: "更新估值",
  "Revalue investment": "更新投资估值",
  "Account ledger": "账户流水",
  "Account settings": "账户设置",
  "Account name": "账户名称",
  "Account type": "账户类型",
  "Account currency": "账户币种",
  Template: "卡模板",
  "Card template": "卡片模板",
  "Single currency": "单币种",
  "Single Currency": "单币种",
  "Global CNY card": "全币种人民币卡",
  "Global Card (Original CCY + CNY Settlement)": "全币种卡（外币入账，人民币结算）",
  "Global CNY Card · Standard Foreign (1.5%)": "全币种卡 · 常见外币卡（1.5% 货转）",
  "Global CNY Card · Custom markup": "全币种卡 · 自定义货转费率",
  "Multi-currency wallet": "多币种钱包",
  "Multi-Currency Wallet": "多币种钱包",
  "Wallet currencies": "钱包币种",
  "FX markup (%)": "货转费率（%）",
  "FX markup (bps)": "货转费率（bps）",
  Cash: "现金",
  Checking: "储蓄/活期",
  Saving: "理财/存款",
  "Credit cards": "信用卡",
  Receivable: "应收款",
  Investment: "投资账户",
  Expenses: "支出科目",
  "No fixed assets yet": "暂无固定资产",
  "Add a purchase to see its value and daily cost.": "登记一笔设备购置，即可按月计提折旧与日均成本。",
  "Net book value": "账面净值",
  "Daily cost": "日均成本",
  "Purchased {value}": "购入于 {value}",
  "Valuation as of {value}": "截至 {value} 估值",
  "{value}/day": "{value}/天",
  "Dispose / Sell": "处置/卖出",
  "Value schedule": "残值详情",
  "Accumulated depreciation": "累计折旧",
  "Monthly depreciation": "当月折旧",
  "Remaining value": "期末残值",
  "Salvage value": "预计残值",
  Period: "期数",
  Month: "月份",
  Posted: "已计提",
  Pending: "待补提",
  "Current month": "本月",
  Upcoming: "待计提",
  "Sell {value}": "卖出 {value}",
  Cancel: "取消",
  Save: "保存",
  Back: "返回",

  // Statistics / Overview
  "of {value} budget": "月预算 {value}",
  "{value}% used": "已用 {value}%",
  "Budget used": "预算使用率",
  "Operating spend": "日常消费",
  CapEx: "购置资产",
  "Monthly real cost": "本月真实成本",
  "Accrual basis": "权责发生制",
  "Operating expenses": "日常费用",
  Cashflow: "现金流",
  "Net cashflow": "现金净流",
  "Cash inflow": "现金流入",
  "Cash outflow": "现金流出",
  "Operating net": "日常收支净额",
  Accrual: "权责损益",
  Operating: "日常收支",
  "Asset purchases": "购置资产",
  "Asset sales": "处置资产",
  "Sale gain / loss": "处置损益",
  "Expenses by category": "分类支出",
  "No expenses this month": "本月暂无支出",
  "Tap a category to inspect": "点击分类查看金额与占比",

  // Settings
  Preferences: "偏好设置",
  "Spending budget (CNY)": "月度消费预算（CNY）",
  "Save budget": "保存预算",
  "Save preferences": "保存偏好",
  "Default payment account": "默认付款账户",
  "Default depreciation method": "默认折旧方式",
  "Evenly over time (Straight-line)": "直线折旧（每月均摊）",
  "More in the early months (SYD)": "加速折旧（年数总和法）",
  Language: "界面语言",
  "Accounts & assets": "账户与资产",
  "Depreciation month": "折旧月份",
  "Run monthly depreciation": "计提本月折旧",
  "Exchange rates & backup": "汇率与数据备份",
  "Today's public FX feed": "今日公开汇率",
  "Check rates": "刷新汇率",
  "Refreshing…": "刷新中…",
  "Export Transactions CSV": "导出流水 CSV",
  "Export JSON Backup": "导出 JSON 备份",
  "Restore JSON Backup": "从 JSON 备份恢复",
  "Confirm restore": "确认覆盖恢复",
  "Restoring…": "正在恢复…",
  "Backup file": "备份文件",
  "Restoring replaces all current accounts, journal entries, and fixed assets with the selected backup.":
    "恢复操作会用所选备份完整覆盖当前的账户、流水与固定资产数据。",
  "Backup restored.": "备份已恢复。",
  "Invalid backup file format.": "备份文件格式无效。",
  "System information": "系统信息",
  "Base currency": "基准币种",
  "Active accounts": "活跃账户数",
  "Local MCP endpoint": "本地 MCP 接口",
  "Server version": "服务端版本",

  // Notices & Validation
  "Budget saved.": "预算已保存。",
  "Preferences saved.": "偏好设置已保存。",
  "Account created.": "账户已创建。",
  "Account updated.": "账户已更新。",
  "Account deleted.": "账户已删除。",
  "Category created.": "分类已创建。",
  "Category updated.": "分类已更新。",
  "Category deleted.": "分类已删除。",
  "Entry saved.": "记账成功。",
  "Entry updated.": "流水已更新。",
  "Entry deleted.": "流水已删除。",
  "Invalid saved entry intent.": "已保存的流水数据无效。",
  "Entry settled.": "账单结算完成。",
  "Asset sale recorded.": "资产处置已入账。",
  "Depreciation is up to date.": "本月折旧已是最新，无需重复计提。",
  "Posted {value} depreciation entry.": "已计提 {value} 笔折旧。",
  "Posted {value} depreciation entries.": "已计提 {value} 笔折旧。",
  "Enter a valid value.": "请输入有效数值。",
  "Please fill in this field.": "请填写此项。",
  "Minimum value: {value}": "最小值为 {value}。",
  "Maximum value: {value}": "最大值为 {value}。",
  "Use increments of {value}.": "请按 {value} 的步长输入。",
  "{value}% markup": "货转费率 {value}%",
  "Exchange rate sources": "汇率来源",
  "Estimated value": "预估价值",
  "Account not found": "找不到该账户",
  "Account unavailable for new entries": "该账户无法新增流水",
  Active: "使用中",
  Idle: "闲置",
  Sold: "已售出",
  Disposed: "已处置",
  "Straight-line": "直线法",
  "Sum-of-years’ digits (SYD)": "年数总和法（SYD）",
  Error: "错误",
  "Wallet group name": "钱包组名称",
  "System accounts": "系统科目",
  "Create account": "创建账户",
  "Current market value": "当前市值",
  "Move to": "转入账户",
  "Paid from": "付款账户",
  "Received into": "收款账户",
  "Opening date": "期初日期",
  "Sale proceeds": "处置收入",
  "Saving…": "正在保存…",
  "Posting…": "正在入账…",
  "Add a note": "添加备注",
  "e.g. Weekly groceries": "例如：本周买菜",
  "Save entry": "保存流水",
  "Record sale": "记录处置",
  "Choose the accounts for this entry.": "请选择本笔流水的账户。",
  "Choose a category for this entry.": "请选择分类。",
  "Enter a description.": "请输入备注。",
  "Opening balance must be nonzero.": "期初余额不能为零。",
  "Enter a valid amount.": "请输入有效金额。",
  "Budget must be greater than zero.": "预算必须大于零。",
  "Amount exceeds the supported range.": "金额超出支持范围。",
  "Cannot post depreciation for a future month": "不能提前计提未来月份的折旧",
  "Unlock Topaz": "解锁 Topaz",
  "Enter your access token to view and manage your ledger.": "请输入访问令牌以查看并管理账本。",
  "Access token": "访问令牌",
  Unlock: "解锁",
  "Unlocking…": "正在解锁…",
  "Invalid access token": "访问令牌无效",
  "Lock ledger": "锁定账本",
  "Daily budget": "本月日常预算",
  "Regular spend": "日常消费",
  "One-off / extraordinary": "专项/偶发大额",
  "One-off": "专项",
  "One-off ({value})": "专项 ({value})",
  "Exclude from daily budget (one-off / extraordinary)": "专项/偶发大额（不计入日常预算）",
  "Large amount (≥50% of monthly budget) — mark as one-off?": "单笔较大（已达月预算 50%+），要标为专项/偶发吗？",
  "Mark as one-off": "标为专项",
  "Remove from daily budget": "移出日常预算",
  "Include in daily budget": "计入日常预算",
  "Budget flag updated.": "预算口径已更新。",
  "Include one-off": "含专项",
  "By parent": "按大类",
  "By subcategory": "按细类",
  "Recurring monthly cost": "月度日常真实成本",
  "One-off expenses": "偶发/专项支出",
  "Total with one-off": "含专项合计",
  "Tap a parent category to choose a subcategory": "点击大类展开选择子分类",
  "Choose a subcategory under {value}": "选择「{value}」下的子分类",
  "No daily expenses this month": "本月暂无日常消费",
  base: "本位币",
  cache: "已缓存",
  live: "在线查询",

  // Financial Report
  Report: "财报",
  "Financial report": "财务报告",
  "FINANCIAL STATEMENT": "财务报告",
  "Annual & period report": "年度 / 周期财报",
  "View report": "查看财报",
  "This month": "本月",
  "This year": "今年",
  "Last year": "去年",
  "Last 12M": "近 12 月",
  "This quarter": "本季度",
  Custom: "自定义",
  From: "起",
  To: "止",
  "Start date must not be after end date.": "开始日期不能晚于结束日期。",
  "Loading report…": "正在生成财务报告…",
  "Copy MD": "复制 MD",
  "Download MD": "下载 MD",
  "Print / PDF": "打印 / PDF",
  "Report copied to clipboard.": "已复制 Markdown 财报到剪贴板。",
  "Markdown downloaded.": "已下载 Markdown 财报。",
  "1 month": "1 个月",
  "{value} months": "{value} 个月",
  "{value} active": "{value} 月活跃",
  "Closing net worth": "期末总净资产",
  "Opening net worth": "期初总净资产",
  "Operating income": "经营总收入",
  "Total spending": "区间总支出",
  "Regular savings": "日常储蓄",
  "Regular savings rate": "日常储蓄率",
  "All-in savings rate": "综合储蓄率",
  "Accrual net income": "权责净收益",
  "Incl. {value} depreciation": "已扣折旧 {value}",
  "Avg {value}/mo": "月均 {value}",
  "Based on {value} active months": "按 {value} 个活跃月折算",
  "Net worth bridge": "净资产变动桥",
  "Double-entry reconciled": "复式配平 · 零误差",
  "Closing balance": "期末净资产",
  "Daily spend": "日常消费",
  "Revaluation": "投资重估",
  "Realized FX": "汇兑损益",
  "Disposal PnL": "处置损益",
  "Opening adj.": "建账补录",
  "Positive driver": "正向增长",
  "Outflow & drag": "流出 / 消耗",
  "Tap or hover any bar to inspect exact figures": "悬停或点击任意柱条查看精确数字",
  "Monthly pulse": "月度收支与净资产脉搏",
  "Monthly cashflow": "月度收支",
  "Net worth curve": "净资产走势",
  "Net savings": "净结余",
  "Investable wealth": "可动用金融资产",
  "Inspect month": "查看该月总览",
  "No activity in this period": "该区间内暂无记账数据",
  "Expense structure": "支出结构排行",
  "Expand all": "展开子项",
  "Collapse all": "收起子项",
  "Income sources": "收入来源构成",
  "Largest outflows": "大额支出明细",
  "No income recorded in this period": "该区间暂无收入记录",
  "No outflows recorded in this period": "该区间暂无支出记录",
  "Balance sheet comparison": "资产负债表对比",
  "Opening ({value})": "期初 ({value})",
  "Closing ({value})": "期末 ({value})",
  Change: "变动",
  "Total net worth": "净资产合计",
  "Asset allocation": "期末资产构成",
  "Liquidity runway": "应急覆盖能力",
  "Liquid covers {value} mo": "现金可覆盖 {value} 个月",
  "Investable covers {value} mo": "可动用金融资产可覆盖 {value} 个月",
  "Liquid cash & banks": "可动用现金与银行",
  "Investments": "投资资产",
  "Non-liquid savings": "非流动储蓄",
  "Receivables": "应收款项",
  "Fixed assets (net)": "固定资产净值",
  "Credit & liabilities": "信用卡与负债",
  "Fixed assets & depreciation": "固定资产与折旧年鉴",
  "Opening net": "期初净值",
  "Period additions": "本期新购",
  "Period depreciation": "本期折旧",
  "Closing net": "期末净值",
  "Book value": "当前净值",
  "Original cost": "原值",
  "Remaining {value}%": "残值率 {value}%",
  "Generated on {value}": "生成于 {value}",
  "Share of change": "占净资产变动",
  "MoM change": "较上月",
  "View accounts": "查看账户明细",
  "View investments": "查看投资账户",
  "View fixed assets": "查看固定资产",
  "No investment balances": "暂无投资账户余额",
  "No active fixed assets": "暂无在役固定资产",
  "No other asset balances": "暂无其他资产余额",
  "Monthly budget": "月度预算",
  "Set monthly budget": "设置月度预算",
  "No monthly budget set yet.": "暂未设置月度预算。",
  Categories: "收支分类",
  "{value} categories": "共 {value} 个分类",
  "No visible categories": "暂无可见分类",
  "Add category": "新增分类",
  "Category name": "分类名称",
  "Create category": "创建分类",
  "Parent category": "父级分类",
  "None (top-level)": "无（作为一级分类）",
  "Delete account": "删除账户",
  "Confirm delete account": "确认删除账户",
  "Category settings": "分类设置",
  "Delete category": "删除分类",
  "Confirm delete category": "确认删除分类",
  "FX Gain/Loss": "汇兑损益",
  "Too many failed login attempts. Try again later.": "登录失败次数过多，请稍后再试。",
  "Back to accounts": "返回账户列表",
  "Please enter your access token.": "请输入访问令牌。",
  "Set via TOPAZ_AUTH_TOKEN or read from <db>.auth-token.": "通过 TOPAZ_AUTH_TOKEN 设置，或查看 <db>.auth-token 文件。",
  "Run depreciation (through {value})": "计提折旧（截至 {value}）",
  "Posts completed months through {value}": "仅计提已结束月份（截至 {value}）",
  "Amount must be greater than 0": "金额必须大于 0。",
  "Amount cannot be negative": "金额不能为负数。",
  "Cannot post depreciation before month end": "当月尚未结束，不能提前计提折旧",
  "Account has ledger entries; archive it instead": "该账户已有记账记录，请改用归档",
  "Account has child accounts; reassign or archive them first": "该账户下仍有子分类，请先调整或删除子分类",
  "System and fixed-asset accounts cannot be deleted": "系统科目和固定资产账户不能删除",
};

const formatters = {
  en: {
    dates: new Intl.DateTimeFormat("en", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }),
  },
  "zh-CN": {
    dates: new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }),
  },
};

const moneyFormatters = new Map<string, Intl.NumberFormat>();
function moneyFormatter(locale: Locale, currency: DisplayCurrency) {
  const key = `${locale}:${currency}`;
  let fmt = moneyFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    });
    moneyFormatters.set(key, fmt);
  }
  return fmt;
}

const liquidRoleLabels: Record<string, string> = {
  CASH: "Cash",
  CHECKING: "Checking",
  SAVING: "Saving",
  CREDIT: "Credit cards",
};

function createTranslator(locale: Locale, displayCurrency: DisplayCurrency = "CNY", fxQuote?: FxQuote) {
  const { dates } = formatters[locale];
  const activeCurrency =
    displayCurrency !== "CNY" && fxQuote?.currency === displayCurrency && fxQuote.rate > 0
      ? displayCurrency
      : "CNY";
  const currencyFmt = moneyFormatter(locale, activeCurrency);
  const baseCurrencyFmt = moneyFormatter(locale, "CNY");
  const t = (key: string, value?: string | number) => {
    const template = locale === "zh-CN" ? (zhCN[key] ?? key) : key;
    return value === undefined ? template : template.replace("{value}", () => String(value));
  };
  return {
    t,
    locale,
    displayCurrency,
    activeCurrency,
    fxQuote,
    money: (minor: number) => {
      const baseUnits = minor / 100;
      const converted = activeCurrency === "CNY" ? baseUnits : baseUnits / fxQuote!.rate;
      return currencyFmt.format(converted);
    },
    compactMoney: (minor: number) => {
      const baseUnits = minor / 100;
      const converted = activeCurrency === "CNY" ? baseUnits : baseUnits / fxQuote!.rate;
      const sign = converted < 0 ? "-" : "";
      const abs = Math.abs(converted);
      const sym = DISPLAY_CURRENCIES.find((c) => c.code === activeCurrency)?.symbol ?? "¥";
      if (locale === "zh-CN") {
        if (abs >= 100_000_000) return `${sign}${sym}${(abs / 100_000_000).toFixed(2)}亿`;
        if (abs >= 10_000) return `${sign}${sym}${(abs / 10_000).toFixed(abs >= 100_000 ? 1 : 2)}万`;
        if (abs >= 1_000) return `${sign}${sym}${Math.round(abs).toLocaleString("en-US")}`;
        return `${sign}${sym}${abs.toFixed(0)}`;
      }
      if (abs >= 1_000_000) return `${sign}${sym}${(abs / 1_000_000).toFixed(2)}M`;
      if (abs >= 1_000) return `${sign}${sym}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
      return `${sign}${sym}${abs.toFixed(0)}`;
    },
    baseMoney: (minor: number) => baseCurrencyFmt.format(minor / 100),
    date: (iso: string) => dates.format(new Date(iso + "T00:00:00Z")),
    liquidName: (role: string) => t(liquidRoleLabels[role] ?? role[0] + role.slice(1).toLowerCase()),
    accountName: (account: Account) => account.name,
    errorText: (message: string) => t(message),
    noticeText: (notice: Notice) =>
      typeof notice === "string"
        ? t(notice)
        : notice.entriesPosted === 0
          ? t("Depreciation is up to date.")
          : t(
              notice.entriesPosted === 1
                ? "Posted {value} depreciation entry."
                : "Posted {value} depreciation entries.",
              notice.entriesPosted,
            ),
  };
}

type I18nValue = ReturnType<typeof createTranslator> & {
  setLocale: (locale: Locale) => void;
  setDisplayCurrency: (currency: DisplayCurrency) => void;
  fxError: boolean;
};
const Context = createContext<I18nValue>({
  ...createTranslator("en"),
  setLocale: () => {},
  setDisplayCurrency: () => {},
  fxError: false,
});

const validCurrencies = new Set<string>(DISPLAY_CURRENCIES.map((c) => c.code));

function readCachedQuote(currency: DisplayCurrency, date: string): FxQuote | undefined {
  try {
    const raw = localStorage.getItem("topaz.fxCache");
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, FxQuote>;
    const entry = parsed[currency];
    if (entry?.date === date && typeof entry.rate === "number" && entry.rate > 0) return entry;
  } catch {
    return undefined;
  }
  return undefined;
}

function writeCachedQuote(quote: FxQuote) {
  try {
    const raw = localStorage.getItem("topaz.fxCache");
    const parsed = raw ? (JSON.parse(raw) as Record<string, FxQuote>) : {};
    parsed[quote.currency] = quote;
    localStorage.setItem("topaz.fxCache", JSON.stringify(parsed));
  } catch {
    // Ignore storage quota errors for optional FX cache.
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    localStorage.getItem("topaz.language") === "zh-CN" ? "zh-CN" : "en",
  );
  const [displayCurrency, setDisplayCurrencyState] = useState<DisplayCurrency>(() => {
    const saved = localStorage.getItem("topaz.displayCurrency");
    return saved && validCurrencies.has(saved) ? (saved as DisplayCurrency) : "CNY";
  });
  const [fxQuote, setFxQuote] = useState<FxQuote | undefined>(() =>
    displayCurrency === "CNY" ? undefined : readCachedQuote(displayCurrency, today()),
  );
  const [fxError, setFxError] = useState(false);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    if (displayCurrency === "CNY") {
      setFxQuote(undefined);
      setFxError(false);
      return;
    }
    const date = today();
    const cached = readCachedQuote(displayCurrency, date);
    setFxQuote(cached);
    setFxError(false);
    let cancelled = false;
    api<{ currency: DisplayCurrency; date: string; rate: number }>(
      "fx/rate?" + new URLSearchParams({ currency: displayCurrency, date }),
    )
      .then((res) => {
        if (cancelled) return;
        const quote = { currency: displayCurrency, date: res.date, rate: res.rate };
        writeCachedQuote(quote);
        setFxQuote(quote);
      })
      .catch(() => {
        if (!cancelled) setFxError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [displayCurrency]);

  const setLocale = (next: Locale) => {
    localStorage.setItem("topaz.language", next);
    setLocaleState(next);
  };
  const setDisplayCurrency = (next: DisplayCurrency) => {
    localStorage.setItem("topaz.displayCurrency", next);
    setDisplayCurrencyState(next);
  };
  return (
    <Context.Provider
      value={{
        ...createTranslator(locale, displayCurrency, fxQuote),
        setLocale,
        setDisplayCurrency,
        fxError,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export const useI18n = () => useContext(Context);
