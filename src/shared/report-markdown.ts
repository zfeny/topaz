import type { BalanceSheetGroupKey, PeriodReport } from "../engine/period-report";

export type ReportMarkdownOptions = {
  locale?: "en" | "zh-CN";
  formatMoney?: (minor: number) => string;
  currencyCode?: string;
};

function defaultFormatMoney(minor: number, currency = "CNY"): string {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const amount = minor / 10 ** digits;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
}

function formatPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

function signedMoney(minor: number, fmt: (m: number) => string): string {
  if (minor > 0) return `+${fmt(minor)}`;
  return fmt(minor);
}

function mdCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

const groupLabels: Record<"en" | "zh-CN", Record<BalanceSheetGroupKey, string>> = {
  en: {
    LIQUID_ASSETS: "Liquid cash & banks",
    INVESTMENT: "Investments",
    RESTRICTED_SAVINGS: "Non-liquid savings",
    RECEIVABLE: "Receivables",
    FIXED: "Fixed assets (net)",
    CREDIT_LIABILITIES: "Credit cards",
    LONG_TERM_LIABILITIES: "Loans & mortgages",
  },
  "zh-CN": {
    LIQUID_ASSETS: "可动用现金与银行",
    INVESTMENT: "投资资产",
    RESTRICTED_SAVINGS: "非流动储蓄",
    RECEIVABLE: "应收款项",
    FIXED: "固定资产净值",
    CREDIT_LIABILITIES: "信用卡账单",
    LONG_TERM_LIABILITIES: "房贷与长期负债",
  },
};

export function formatPeriodReportMarkdown(
  report: PeriodReport,
  options: ReportMarkdownOptions = {},
): string {
  const locale = options.locale === "zh-CN" ? "zh-CN" : "en";
  const zh = locale === "zh-CN";
  const currency = options.currencyCode ?? "CNY";
  const fmt = options.formatMoney ?? ((minor: number) => defaultFormatMoney(minor, currency));
  const { period, summary, bridge, monthly, expenseCategories, incomeCategories, topExpenses, balanceSheet, fixedAssets } =
    report;

  const lines: string[] = [];
  lines.push(
    zh
      ? `# Topaz 财务报告（${period.fromDate} 至 ${period.toDate}）`
      : `# Topaz Financial Statement (${period.fromDate} – ${period.toDate})`,
  );
  lines.push("");
  lines.push(
    zh
      ? `> 展示币种：\`${currency}\` · 覆盖 ${period.monthCount} 个月（活跃 ${period.activeMonthCount} 个月）· 凭证 ${period.entryCount} 笔`
      : `> Display currency: \`${currency}\` · ${period.monthCount} months (${period.activeMonthCount} active) · ${period.entryCount} entries`,
  );
  lines.push("");

  // 1. Executive Summary
  lines.push(zh ? "## 1. 核心概览" : "## 1. Executive Summary");
  lines.push("");
  lines.push(zh ? "| 指标 | 金额 / 比率 |" : "| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(
    `| ${zh ? "期末总净资产" : "Closing net worth"} | **${fmt(summary.closingNetWorth)}** (${signedMoney(summary.netWorthChange, fmt)}${summary.netWorthChangeRate !== null ? `, ${formatPct(summary.netWorthChangeRate)}` : ""}) |`,
  );
  lines.push(`| ${zh ? "期初总净资产" : "Opening net worth"} (${period.openingAsOfDate}) | ${fmt(summary.openingNetWorth)} |`);
  lines.push(`| ${zh ? "经营总收入" : "Operating income"} | ${fmt(summary.income)} |`);
  lines.push(`| ${zh ? "日常消费支出" : "Regular spending"} | ${fmt(summary.regularExpense)} |`);
  if (summary.extraordinaryExpense > 0) {
    lines.push(`| ${zh ? "专项 / 偶发支出" : "One-off / extraordinary"} | ${fmt(summary.extraordinaryExpense)} |`);
  }
  if (summary.capex > 0) {
    lines.push(`| ${zh ? "固定资产资本开支 (CapEx)" : "Capital expenditure (CapEx)"} | ${fmt(summary.capex)} |`);
  }
  lines.push(
    `| ${zh ? "日常储蓄 / 储蓄率" : "Regular savings / rate"} | ${fmt(summary.regularSavings)} (${formatPct(summary.regularSavingsRate)}) |`,
  );
  lines.push(
    `| ${zh ? "综合净储蓄 / 储蓄率" : "Total net savings / rate"} | ${fmt(summary.totalSavings)} (${formatPct(summary.totalSavingsRate)}) |`,
  );
  lines.push(`| ${zh ? "权责净收益（含折旧）" : "Accrual net income (incl. depr.)"} | ${fmt(summary.accrualNetIncome)} |`);
  if (summary.investableRunwayMonths !== null) {
    lines.push(
      `| ${zh ? "可动用金融资产覆盖月数" : "Investable liquidity runway"} | ${summary.investableRunwayMonths.toFixed(1)} ${zh ? "个月" : "months"} |`,
    );
  }
  lines.push("");

  // 2. Net Worth Bridge
  lines.push(zh ? "## 2. 净资产变动桥（复式配平）" : "## 2. Net Worth Bridge (Reconciled)");
  lines.push("");
  lines.push(zh ? "| 驱动项 | 变动额 |" : "| Driver | Impact |");
  lines.push("| --- | ---: |");
  lines.push(`| ${zh ? "期初净资产" : "Opening net worth"} | ${fmt(bridge.openingNetWorth)} |`);
  lines.push(`| ${zh ? "经营收入" : "Operating income"} | ${signedMoney(bridge.operatingIncome, fmt)} |`);
  lines.push(`| ${zh ? "日常消费" : "Regular spending"} | ${signedMoney(bridge.regularExpense, fmt)} |`);
  if (bridge.extraordinaryExpense !== 0) {
    lines.push(`| ${zh ? "专项 / 偶发支出" : "One-off expenses"} | ${signedMoney(bridge.extraordinaryExpense, fmt)} |`);
  }
  if (bridge.investmentRevaluation !== 0) {
    lines.push(`| ${zh ? "投资市值重估" : "Investment revaluation"} | ${signedMoney(bridge.investmentRevaluation, fmt)} |`);
  }
  if (bridge.realizedFx !== 0) {
    lines.push(`| ${zh ? "已实现汇兑损益" : "Realized FX gain/loss"} | ${signedMoney(bridge.realizedFx, fmt)} |`);
  }
  if (bridge.depreciation !== 0) {
    lines.push(`| ${zh ? "固定资产折旧" : "Asset depreciation"} | ${signedMoney(bridge.depreciation, fmt)} |`);
  }
  if (bridge.disposalPnl !== 0) {
    lines.push(`| ${zh ? "资产处置损益" : "Asset disposal PnL"} | ${signedMoney(bridge.disposalPnl, fmt)} |`);
  }
  if (bridge.openingAdjustments !== 0) {
    lines.push(`| ${zh ? "期初余额建账调整" : "Opening balance adjustments"} | ${signedMoney(bridge.openingAdjustments, fmt)} |`);
  }
  lines.push(`| **${zh ? "期末净资产" : "Closing net worth"}** | **${fmt(bridge.closingNetWorth)}** |`);
  lines.push("");

  // 3. Monthly Trend
  if (monthly.length > 0) {
    lines.push(zh ? "## 3. 月度收支与净资产走势" : "## 3. Monthly Cashflow & Net Worth");
    lines.push("");
    lines.push(
      zh
        ? "| 月份 | 收入 | 日常支出 | 偶发 | CapEx | 折旧 | 月末净资产 |"
        : "| Month | Income | Regular | One-off | CapEx | Depr. | Closing Net Worth |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of monthly) {
      lines.push(
        `| ${m.month} | ${fmt(m.income)} | ${fmt(m.regularExpense)} | ${fmt(m.extraordinaryExpense)} | ${fmt(m.capex)} | ${fmt(m.depreciation)} | ${fmt(m.closingNetWorth)} |`,
      );
    }
    lines.push("");
  }

  // 4. Spending Breakdown
  if (expenseCategories.length > 0) {
    lines.push(zh ? "## 4. 支出分类结构" : "## 4. Expense Breakdown");
    lines.push("");
    lines.push(
      zh
        ? "| 分类 | 日常 | 偶发 | 合计 | 占比 |"
        : "| Category | Regular | One-off | Total | Share |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: |");
    const grandTotal = expenseCategories.reduce((s, c) => s + c.totalMinor, 0);
    for (const cat of expenseCategories) {
      const share = grandTotal > 0 ? cat.totalMinor / grandTotal : null;
      lines.push(
        `| **${mdCell(cat.name)}** | ${fmt(cat.regularMinor)} | ${fmt(cat.extraordinaryMinor)} | ${fmt(cat.totalMinor)} | ${formatPct(share)} |`,
      );
      for (const child of cat.children) {
        const cShare = grandTotal > 0 ? child.totalMinor / grandTotal : null;
        lines.push(
          `| ↳ ${mdCell(child.name)} | ${fmt(child.regularMinor)} | ${fmt(child.extraordinaryMinor)} | ${fmt(child.totalMinor)} | ${formatPct(cShare)} |`,
        );
      }
    }
    lines.push("");
  }

  if (incomeCategories.length > 0) {
    lines.push(zh ? "### 收入来源" : "### Income Sources");
    lines.push("");
    lines.push(zh ? "| 来源 | 金额 | 笔数 |" : "| Source | Amount | Entries |");
    lines.push("| --- | ---: | ---: |");
    for (const inc of incomeCategories) {
      lines.push(`| ${mdCell(inc.name)} | ${fmt(inc.amountMinor)} | ${inc.entryCount} |`);
    }
    lines.push("");
  }

  if (topExpenses.length > 0) {
    lines.push(zh ? "### 大额支出明细" : "### Largest Outflows");
    lines.push("");
    lines.push(zh ? "| 日期 | 摘要 | 分类 | 标记 | 金额 |" : "| Date | Description | Category | Tag | Amount |");
    lines.push("| --- | --- | --- | --- | ---: |");
    for (const item of topExpenses.slice(0, 8)) {
      const tag =
        item.intentType === "ASSET_BUY"
          ? "CapEx"
          : item.excludeFromBudget
            ? zh
              ? "偶发"
              : "One-off"
            : zh
              ? "日常"
              : "Regular";
      lines.push(`| ${item.entryDate} | ${mdCell(item.description)} | ${mdCell(item.categoryName)} | ${tag} | ${fmt(item.amountMinor)} |`);
    }
    lines.push("");
  }

  // 5. Balance Sheet Comparison
  lines.push(zh ? "## 5. 资产负债表对比（期初 vs 期末）" : "## 5. Balance Sheet Comparison");
  lines.push("");
  lines.push(
    zh
      ? `| 类别 | 期初 (${period.openingAsOfDate}) | 期末 (${period.toDate}) | 变动 |`
      : `| Group | Opening (${period.openingAsOfDate}) | Closing (${period.toDate}) | Change |`,
  );
  lines.push("| --- | ---: | ---: | ---: |");
  for (const grp of balanceSheet.groups) {
    lines.push(
      `| **${groupLabels[locale][grp.key]}** | ${fmt(grp.openingMinor)} | ${fmt(grp.closingMinor)} | ${signedMoney(grp.changeMinor, fmt)} |`,
    );
  }
  lines.push(
    `| **${zh ? "净资产合计" : "Total net worth"}** | **${fmt(balanceSheet.opening.netWorth)}** | **${fmt(balanceSheet.closing.netWorth)}** | **${signedMoney(summary.netWorthChange, fmt)}** |`,
  );
  lines.push("");

  // 6. Fixed Assets
  if (fixedAssets.items.length > 0) {
    lines.push(zh ? "## 6. 固定资产与折旧" : "## 6. Fixed Assets & Depreciation");
    lines.push("");
    lines.push(
      zh
        ? `期初净值 ${fmt(fixedAssets.openingNetMinor)} · 本期新购 ${fmt(fixedAssets.additionsMinor)} · 本期折旧 ${fmt(fixedAssets.depreciationMinor)} · 期末净值 **${fmt(fixedAssets.closingNetMinor)}**`
        : `Opening net ${fmt(fixedAssets.openingNetMinor)} · Additions ${fmt(fixedAssets.additionsMinor)} · Depreciation ${fmt(fixedAssets.depreciationMinor)} · Closing net **${fmt(fixedAssets.closingNetMinor)}**`,
    );
    lines.push("");
    lines.push(zh ? "| 资产 | 购入日期 | 原值 | 本期折旧 | 期末净值 | 状态 |" : "| Asset | Purchased | Cost | Period Depr. | Book Value | Status |");
    lines.push("| --- | --- | ---: | ---: | ---: | --- |");
    for (const item of fixedAssets.items) {
      lines.push(
        `| ${mdCell(item.name)} | ${item.purchaseDate} | ${fmt(item.purchasePriceMinor)} | ${fmt(item.periodDepreciationMinor)} | ${fmt(item.bookValueMinor)} | ${item.status} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}
