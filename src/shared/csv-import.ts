import { fraction } from "./money";

export type CsvPreset = "wechat" | "alipay" | "generic";
export type ImportRowKind = "EXPENSE" | "INCOME" | "TRANSFER";

export type GenericColumnMap = {
  dateCol: number;
  descriptionCol: number;
  amountCol: number;
  incomeCol: number; // -1 if unused
  expenseCol: number; // -1 if unused
  directionCol: number; // -1 if unused
  categoryCol: number; // -1 if unused
};

export type ParsedCsvRow = {
  id: string;
  rowIndex: number;
  entryDate: string;
  kind: ImportRowKind;
  amountMinor: number;
  description: string;
  rawCategory: string;
  rawPayment: string;
  rawStatus: string;
  selected: boolean;
  skipReason?: "neutral" | "closed_or_refunded" | "duplicate";
  possibleDuplicate?: boolean;
};

export type CsvParseResult = {
  preset: CsvPreset;
  headers: string[];
  headerRowIndex: number;
  sampleRows: string[][];
  genericMap: GenericColumnMap;
  rows: ParsedCsvRow[];
  skippedInvalidCount: number;
};

export function decodeCsvBytes(bytes: Uint8Array): string {
  // Strip UTF-8 BOM if present
  const body =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(body);
    } catch {
      return new TextDecoder("utf-8").decode(body);
    }
  }
}

export function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function normalizeHeader(cell: string): string {
  return cell.replace(/^\uFEFF/, "").trim().toLowerCase();
}

export function parseDateToIso(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD (with optional time)
  const ymd = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    return validateCalendarDate(y, m, d);
  }
  // YYYYMMDD
  const compact = cleaned.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    return validateCalendarDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  }
  // MM/DD/YYYY
  const mdy = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) {
    return validateCalendarDate(Number(mdy[3]), Number(mdy[1]), Number(mdy[2]));
  }
  return null;
}

function validateCalendarDate(y: number, m: number, d: number): string | null {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const ts = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

export function parseAmountToSignedMinor(raw: string, currency: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[¥￥$€£฿₩,\s]/g, "").replace(/^[A-Z]{3}\s*/i, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const digits = fraction(currency);
  const [whole, dec = ""] = s.split(".");
  const padded = dec.slice(0, digits).padEnd(digits, "0");
  // Round half-up if extra decimal digits exist
  let minor = Number(whole + padded);
  if (dec.length > digits && Number(dec[digits]) >= 5) {
    minor += 1;
  }
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

function findHeaderRow(matrix: string[][]): { preset: CsvPreset; index: number } {
  const limit = Math.min(matrix.length, 40);
  for (let i = 0; i < limit; i++) {
    const cols = matrix[i]!.map(normalizeHeader);
    const hasTime = cols.some((c) => c === "交易时间" || c === "交易创建时间" || c === "付款时间");
    const hasDirection = cols.some((c) => c === "收/支");
    if (hasTime && hasDirection) {
      if (cols.some((c) => c.includes("金额(元)") || c === "交易类型")) {
        return { preset: "wechat", index: i };
      }
      if (cols.some((c) => c === "交易分类" || c === "商品说明" || c === "商品名称" || c === "交易状态")) {
        return { preset: "alipay", index: i };
      }
    }
  }
  // Fall back to first row with at least 2 non-empty columns
  for (let i = 0; i < limit; i++) {
    const nonEmpty = matrix[i]!.filter((c) => c.trim().length > 0).length;
    if (nonEmpty >= 2) return { preset: "generic", index: i };
  }
  return { preset: "generic", index: 0 };
}

export function guessGenericColumnMap(headers: string[]): GenericColumnMap {
  const lower = headers.map(normalizeHeader);
  const find = (patterns: RegExp[]) =>
    lower.findIndex((h) => patterns.some((p) => p.test(h)));

  const dateCol = find([/^(date|entry.?date|交易时间|日期|时间|交易日期|记账日期)$/i, /date|时间|日期/i]);
  const amountCol = find([/^(amount|金额|金额\(元\)|发生额|交易金额)$/i, /amount|金额/i]);
  const incomeCol = find([/^(income|credit|收入|贷方|存入)$/i]);
  const expenseCol = find([/^(expense|debit|支出|借方|支出金额)$/i]);
  const directionCol = find([/^(type|direction|收\/支|收支|类型|借贷)$/i]);
  const descriptionCol = find([
    /^(description|memo|note|payee|merchant|摘要|备注|商品|商品说明|交易对方|说明)$/i,
    /desc|memo|payee|摘要|商品|备注|对方/i,
  ]);
  const categoryCol = find([/^(category|交易分类|分类|类别)$/i, /category|分类/i]);

  return {
    dateCol: dateCol >= 0 ? dateCol : 0,
    descriptionCol: descriptionCol >= 0 ? descriptionCol : Math.min(1, Math.max(0, headers.length - 1)),
    amountCol: amountCol >= 0 ? amountCol : Math.min(2, Math.max(0, headers.length - 1)),
    incomeCol,
    expenseCol,
    directionCol,
    categoryCol,
  };
}

function cleanWechatAlipayText(parts: string[]): string {
  const filtered = parts
    .map((p) => p.trim())
    .filter((p) => p && p !== "/" && p !== "-" && p !== '""');
  const unique: string[] = [];
  for (const p of filtered) {
    if (!unique.some((u) => u === p || u.includes(p))) {
      unique.push(p);
    }
  }
  return unique.join(" · ").slice(0, 120);
}

function parseDirection(raw: string): "EXPENSE" | "INCOME" | "NEUTRAL" | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === "支出" || s === "出" || s === "expense" || s === "out" || s === "debit" || s === "借") return "EXPENSE";
  if (s === "收入" || s === "入" || s === "income" || s === "in" || s === "credit" || s === "贷") return "INCOME";
  if (s === "/" || s === "不计收支" || s === "其他" || s === "中性交易" || s === "transfer" || s === "转账") return "NEUTRAL";
  return null;
}

export function parseStatementCsv(
  text: string,
  currency: string,
  options?: { preset?: CsvPreset; genericMap?: GenericColumnMap },
): CsvParseResult {
  const matrix = parseCsvMatrix(text);
  if (matrix.length === 0) {
    return {
      preset: options?.preset ?? "generic",
      headers: [],
      headerRowIndex: 0,
      sampleRows: [],
      genericMap: { dateCol: 0, descriptionCol: 1, amountCol: 2, incomeCol: -1, expenseCol: -1, directionCol: -1, categoryCol: -1 },
      rows: [],
      skippedInvalidCount: 0,
    };
  }

  const detected = findHeaderRow(matrix);
  const preset = options?.preset ?? detected.preset;
  const headerRowIndex = preset === detected.preset ? detected.index : detected.index;
  const headers = matrix[headerRowIndex] ?? [];
  const dataRows = matrix.slice(headerRowIndex + 1);
  const genericMap = options?.genericMap ?? guessGenericColumnMap(headers);

  const colIndex = (candidates: string[]) => {
    const norm = headers.map(normalizeHeader);
    for (const name of candidates) {
      const idx = norm.indexOf(name.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const rows: ParsedCsvRow[] = [];
  let skippedInvalidCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i]!;
    if (r.every((c) => !c)) continue;

    if (preset === "wechat") {
      const timeIdx = colIndex(["交易时间"]);
      const typeIdx = colIndex(["交易类型"]);
      const peerIdx = colIndex(["交易对方"]);
      const itemIdx = colIndex(["商品"]);
      const dirIdx = colIndex(["收/支"]);
      const amtIdx = colIndex(["金额(元)", "金额"]);
      const payIdx = colIndex(["支付方式"]);
      const statusIdx = colIndex(["当前状态"]);
      const noteIdx = colIndex(["备注"]);

      const entryDate = parseDateToIso(r[timeIdx] ?? "");
      const signed = parseAmountToSignedMinor(r[amtIdx] ?? "", currency);
      if (!entryDate || signed === null || signed === 0) {
        skippedInvalidCount += 1;
        continue;
      }
      const dir = parseDirection(r[dirIdx] ?? "");
      const rawStatus = (r[statusIdx] ?? "").trim();
      const isClosedOrRefunded = /已全额退款|已关闭|交易关闭|已撤销|退款成功/.test(rawStatus);
      const isNeutral = dir === "NEUTRAL" || dir === null;
      const kind: ImportRowKind =
        dir === "INCOME" ? "INCOME" : dir === "EXPENSE" ? "EXPENSE" : "TRANSFER";
      const description =
        cleanWechatAlipayText([r[peerIdx] ?? "", r[itemIdx] ?? "", r[noteIdx] ?? ""]) ||
        (r[typeIdx] ?? "").trim() ||
        "WeChat";

      const skipReason = isClosedOrRefunded
        ? "closed_or_refunded"
        : isNeutral
          ? "neutral"
          : undefined;

      rows.push({
        id: `csv-${i}`,
        rowIndex: headerRowIndex + 2 + i,
        entryDate,
        kind,
        amountMinor: Math.abs(signed),
        description,
        rawCategory: (r[typeIdx] ?? "").trim(),
        rawPayment: (r[payIdx] ?? "").trim(),
        rawStatus,
        selected: !skipReason,
        skipReason,
      });
      continue;
    }

    if (preset === "alipay") {
      const timeIdx = colIndex(["交易时间", "交易创建时间", "付款时间"]);
      const catIdx = colIndex(["交易分类"]);
      const peerIdx = colIndex(["交易对方"]);
      const itemIdx = colIndex(["商品说明", "商品名称"]);
      const dirIdx = colIndex(["收/支"]);
      const amtIdx = colIndex(["金额", "金额（元）", "金额(元)"]);
      const payIdx = colIndex(["收/付款方式"]);
      const statusIdx = colIndex(["交易状态"]);
      const noteIdx = colIndex(["备注"]);

      const entryDate = parseDateToIso(r[timeIdx] ?? "");
      const signed = parseAmountToSignedMinor(r[amtIdx] ?? "", currency);
      if (!entryDate || signed === null || signed === 0) {
        skippedInvalidCount += 1;
        continue;
      }
      const dir = parseDirection(r[dirIdx] ?? "");
      const rawStatus = (r[statusIdx] ?? "").trim();
      const isClosedOrRefunded = /交易关闭|已全额退款|退款成功|关闭/.test(rawStatus);
      const isNeutral = dir === "NEUTRAL" || dir === null;
      const kind: ImportRowKind =
        dir === "INCOME" ? "INCOME" : dir === "EXPENSE" ? "EXPENSE" : "TRANSFER";
      const description =
        cleanWechatAlipayText([r[peerIdx] ?? "", r[itemIdx] ?? "", r[noteIdx] ?? ""]) ||
        (r[catIdx] ?? "").trim() ||
        "Alipay";

      const skipReason = isClosedOrRefunded
        ? "closed_or_refunded"
        : isNeutral
          ? "neutral"
          : undefined;

      rows.push({
        id: `csv-${i}`,
        rowIndex: headerRowIndex + 2 + i,
        entryDate,
        kind,
        amountMinor: Math.abs(signed),
        description,
        rawCategory: (r[catIdx] ?? "").trim(),
        rawPayment: (r[payIdx] ?? "").trim(),
        rawStatus,
        selected: !skipReason,
        skipReason,
      });
      continue;
    }

    // Generic CSV mapping
    const entryDate = parseDateToIso(r[genericMap.dateCol] ?? "");
    if (!entryDate) {
      skippedInvalidCount += 1;
      continue;
    }

    let kind: ImportRowKind = "EXPENSE";
    let amountMinor = 0;

    if (genericMap.incomeCol >= 0 || genericMap.expenseCol >= 0) {
      const inc = genericMap.incomeCol >= 0 ? parseAmountToSignedMinor(r[genericMap.incomeCol] ?? "", currency) : null;
      const exp = genericMap.expenseCol >= 0 ? parseAmountToSignedMinor(r[genericMap.expenseCol] ?? "", currency) : null;
      if (inc && Math.abs(inc) > 0) {
        kind = "INCOME";
        amountMinor = Math.abs(inc);
      } else if (exp && Math.abs(exp) > 0) {
        kind = "EXPENSE";
        amountMinor = Math.abs(exp);
      } else {
        skippedInvalidCount += 1;
        continue;
      }
    } else {
      const signed = parseAmountToSignedMinor(r[genericMap.amountCol] ?? "", currency);
      if (signed === null || signed === 0) {
        skippedInvalidCount += 1;
        continue;
      }
      amountMinor = Math.abs(signed);
      const dir = genericMap.directionCol >= 0 ? parseDirection(r[genericMap.directionCol] ?? "") : null;
      if (dir === "INCOME") kind = "INCOME";
      else if (dir === "EXPENSE") kind = "EXPENSE";
      else if (dir === "NEUTRAL") kind = "TRANSFER";
      else kind = signed < 0 ? "EXPENSE" : "INCOME";
    }

    const description =
      (genericMap.descriptionCol >= 0 ? (r[genericMap.descriptionCol] ?? "").trim() : "") ||
      (genericMap.categoryCol >= 0 ? (r[genericMap.categoryCol] ?? "").trim() : "") ||
      "Imported transaction";

    rows.push({
      id: `csv-${i}`,
      rowIndex: headerRowIndex + 2 + i,
      entryDate,
      kind,
      amountMinor,
      description: description.slice(0, 120),
      rawCategory: genericMap.categoryCol >= 0 ? (r[genericMap.categoryCol] ?? "").trim() : "",
      rawPayment: "",
      rawStatus: "",
      selected: kind !== "TRANSFER",
      skipReason: kind === "TRANSFER" ? "neutral" : undefined,
    });
  }

  return {
    preset,
    headers,
    headerRowIndex,
    sampleRows: dataRows.slice(0, 3),
    genericMap,
    rows,
    skippedInvalidCount,
  };
}

const EXPENSE_KEYWORD_GROUPS: Array<{ keywords: RegExp; categoryHints: RegExp }> = [
  {
    keywords: /餐饮|美食|外卖|美团|饿了么|肯德基|麦当劳|星巴克|瑞幸|咖啡|奶茶|霸王茶姬|喜茶|超市|买菜|盒马|叮咚|山姆|便利店|7-?eleven|罗森|全家|食堂|餐厅|火锅|烧烤|grocery|food|dining|coffee|restaurant/i,
    categoryHints: /餐饮|饮食|吃|食品|买菜|生鲜|日用|basic|food|dining|grocer/i,
  },
  {
    keywords: /交通|出行|地铁|公交|滴滴|高德打车|网约车|出租车|高铁|铁路|12306|航空|机票|加油|中石化|中石油|停车|高速|etc|uber|grab|metro|transit|transport/i,
    categoryHints: /交通|出行|通勤|车|transport|commut|travel/i,
  },
  {
    keywords: /房租|物业|水电|燃气|电费|水费|话费|宽带|联通|移动|电信|暖气|rent|utility|electric|internet|telecom/i,
    categoryHints: /居住|住房|房租|水电|账单|通信|housing|rent|utilit|bill|basic/i,
  },
  {
    keywords: /医疗|医院|药房|药店|诊所|挂号|体检|牙科|医保|pharmacy|hospital|medical|clinic|health/i,
    categoryHints: /医疗|健康|医药|health|medical/i,
  },
  {
    keywords: /淘宝|天猫|京东|拼多多|唯品会|优衣库|服饰|日用百货|数码|电子|宜家|amazon|shop|store|mall/i,
    categoryHints: /购物|日用|生活|服饰|lifestyle|shopping/i,
  },
  {
    keywords: /会员|订阅|icloud|apple|spotify|netflix|youtube|steam|电影|游戏|视频|腾讯视频|爱奇艺|b站|bilibili|娱乐|健身|旅游|酒店|leisure|entertainment|subscription|game/i,
    categoryHints: /娱乐|休闲|订阅|软件|旅游|leisure|entertain|sub/i,
  },
  {
    keywords: /书|课程|教育|培训|学费|考试|英语|book|course|education|learning|growth/i,
    categoryHints: /学习|成长|教育|书籍|growth|education|learn/i,
  },
];

const INCOME_KEYWORD_GROUPS: Array<{ keywords: RegExp; categoryHints: RegExp }> = [
  {
    keywords: /工资|薪资|发薪|奖金|年终|salary|payroll|bonus/i,
    categoryHints: /工资|薪|salary|income/i,
  },
  {
    keywords: /利息|分红|理财|股息|收益|interest|dividend/i,
    categoryHints: /理财|利息|投资|分红|interest|dividend|income/i,
  },
];

export function guessCategoryAccountId(
  row: Pick<ParsedCsvRow, "kind" | "description" | "rawCategory">,
  categories: Array<{ id: string; name: string }>,
  fallbackId: string,
): string {
  if (categories.length === 0) return fallbackId;
  const hay = `${row.rawCategory} ${row.description}`.trim();
  if (!hay) return fallbackId;

  // 1. Direct name substring match against user's own category names
  const rawCatLower = row.rawCategory.toLowerCase();
  if (rawCatLower) {
    const direct = categories.find(
      (c) =>
        c.name.toLowerCase() === rawCatLower ||
        rawCatLower.includes(c.name.toLowerCase()) ||
        c.name.toLowerCase().includes(rawCatLower),
    );
    if (direct) return direct.id;
  }

  // 2. Keyword group heuristic match
  const rules = row.kind === "INCOME" ? INCOME_KEYWORD_GROUPS : EXPENSE_KEYWORD_GROUPS;
  for (const rule of rules) {
    if (!rule.keywords.test(hay)) continue;
    const hit = categories.find((c) => rule.categoryHints.test(c.name));
    if (hit) return hit.id;
  }

  return fallbackId;
}

export type ExistingEntryDigest = {
  entryDate: string;
  intentType: string;
  amountMinor: number;
};

export function markDuplicateImportRows(
  rows: ParsedCsvRow[],
  existing: ExistingEntryDigest[],
): ParsedCsvRow[] {
  const bucket = new Map<string, number>();
  for (const e of existing) {
    const dir =
      e.intentType === "EXPENSE"
        ? "EXPENSE"
        : e.intentType === "INCOME"
          ? "INCOME"
          : e.intentType === "TRANSFER"
            ? "TRANSFER"
            : null;
    if (!dir) continue;
    const key = `${e.entryDate}|${dir}|${Math.abs(e.amountMinor)}`;
    bucket.set(key, (bucket.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    const key = `${row.entryDate}|${row.kind}|${Math.abs(row.amountMinor)}`;
    const count = bucket.get(key) ?? 0;
    if (count > 0) {
      bucket.set(key, count - 1);
      return {
        ...row,
        possibleDuplicate: true,
        selected: false,
        skipReason: row.skipReason ?? "duplicate",
      };
    }
    return row;
  });
}
