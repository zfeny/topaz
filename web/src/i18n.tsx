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
  | "Account created."
  | "Account updated."
  | "Entry saved."
  | "Edit entry"
  | "Save changes"
  | "Delete"
  | "Confirm delete"
  | "Entry updated."
  | "Entry deleted."
  | "Entry settled."
  | "Asset sale recorded."
  | { entriesPosted: number };

const zhCN: Record<string, string> = {
  // Navigation & shell
  Workspace: "工作台",
  Transactions: "流水明细",
  Accounts: "账户",
  "Quick entry": "记一笔",
  "Add entry": "记一笔",
  Statistics: "统计",
  Settings: "设置",
  "Mobile navigation": "底部导航",
  "Main navigation": "主导航",
  "Reporting month": "统计月份",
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

  // Transactions & Ledger
  "Monthly cashflow spend": "本月现金支出",
  "{value} over budget": "已超预算 {value}",
  "{value} remaining": "剩余预算 {value}",
  "Journal entries": "记账流水",
  Category: "分类",
  Months: "月份",
  "1 entry": "1 笔",
  "{value} entries": "{value} 笔",
  "No entries this month": "本月暂无流水",
  "Your recorded transactions will appear here.": "记一笔后，流水明细会显示在这里。",
  "No transactions recorded for this month": "本月暂无流水记录",
  "Journal postings · CNY": "复式分录 · 人民币",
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
  "Buy Asset": "购入资产",
  "Revalue Invest": "投资估值",
  Opening: "期初建账",
  "No eligible accounts": "暂无可用账户",
  "Spend currency": "消费币种",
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
  "Net worth as of {value}": "截至 {value} 的净资产",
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
  "Add Card / Account": "新增账户/卡片",
  "Add Asset": "新增资产",
  "Buy asset": "购入资产",
  Balance: "余额",
  All: "全部",
  Archived: "已归档",
  "All accounts": "全部账户",
  "All dates": "全部日期",
  "Back to {value}": "返回{value}",
  "Account balance": "账户余额",
  "Booked CNY equivalent": "折合人民币",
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
  "Period": "期数",
  "Month": "月份",
  "Posted": "已计提",
  "Current month": "本月",
  "Upcoming": "待计提",
  "Sell {value}": "卖出 {value}",
  Cancel: "取消",
  Save: "保存",

  // Statistics
  "of {value} budget": "月预算 {value}",
  "{value}% used": "已用 {value}%",
  "Budget used": "预算使用率",
  "Operating spend": "日常消费",
  CapEx: "购置资产",
  "Monthly real cost": "本月真实成本",
  "Accrual basis": "权责发生制",
  "Operating expenses": "日常费用",
  Cashflow: "现金流",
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
  base: "本位币",
  cache: "已缓存",
  live: "在线查询",
};

const formatters = {
  en: {
    currency: new Intl.NumberFormat("en", {
      style: "currency",
      currency: "CNY",
      currencyDisplay: "narrowSymbol",
    }),
    dates: new Intl.DateTimeFormat("en", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }),
  },
  "zh-CN": {
    currency: new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: "CNY",
      currencyDisplay: "narrowSymbol",
    }),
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

function createTranslator(locale: Locale, displayCurrency: DisplayCurrency = "CNY", fxQuote?: FxQuote) {
  const { dates } = formatters[locale];
  const activeCurrency =
    displayCurrency !== "CNY" && fxQuote?.currency === displayCurrency && fxQuote.rate > 0
      ? displayCurrency
      : "CNY";
  const currencyFmt = moneyFormatter(locale, activeCurrency);
  const t = (key: string, value?: string | number) => {
    const template = locale === "zh-CN" ? (zhCN[key] ?? key) : key;
    return value === undefined ? template : template.replace("{value}", () => String(value));
  };
  return {
    t,
    locale,
    displayCurrency,
    fxQuote,
    money: (minor: number) => {
      const baseUnits = minor / 100;
      const converted = activeCurrency === "CNY" ? baseUnits : baseUnits / fxQuote!.rate;
      return currencyFmt.format(converted);
    },
    date: (iso: string) => dates.format(new Date(iso + "T00:00:00Z")),
    liquidName: (role: string) => t(role[0] + role.slice(1).toLowerCase()),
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
