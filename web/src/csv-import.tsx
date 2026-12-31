import { useMemo, useRef, useState } from "react";
import { Check, FileSpreadsheet, Upload } from "lucide-react";
import type { Intent } from "../../src/engine/intents";
import {
  decodeCsvBytes,
  guessCategoryAccountId,
  markDuplicateImportRows,
  parseStatementCsv,
  type CsvPreset,
  type GenericColumnMap,
  type ImportRowKind,
  type ParsedCsvRow,
} from "../../src/shared/csv-import";
import { api, decimalAmount, entryTotalMinor, funds, type Account, type Bootstrap } from "./data";
import { useI18n, type Notice } from "./i18n";
import { Alert, Modal, Select } from "./ui";

type EditableImportRow = ParsedCsvRow & {
  accountId: string;
  categoryId: string;
  transferToId: string;
};

function leafCategories(accounts: Account[], subtype: "OPERATING_EXPENSE" | "OPERATING_INCOME"): Account[] {
  const active = accounts.filter((a) => !a.isArchived && a.subtype === subtype);
  const parentIds = new Set(active.map((a) => a.parentId).filter(Boolean));
  return active.filter((a) => !parentIds.has(a.id));
}

export function CsvImportModal({
  accounts,
  close,
  done,
}: {
  accounts: Account[];
  close: () => void;
  done: (msg: Notice) => void;
}) {
  const { t, accountName, baseCurrency, money } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);

  const fundAccounts = useMemo(
    () => accounts.filter((a) => funds(a) && !a.isArchived),
    [accounts],
  );
  const expenseCats = useMemo(() => leafCategories(accounts, "OPERATING_EXPENSE"), [accounts]);
  const incomeCats = useMemo(() => leafCategories(accounts, "OPERATING_INCOME"), [accounts]);

  const [defaultAccountId, setDefaultAccountId] = useState<string>(() => {
    const baseFund = fundAccounts.find((a) => a.currency === baseCurrency);
    return baseFund?.id ?? fundAccounts[0]?.id ?? "";
  });
  const [defaultTransferToId, setDefaultTransferToId] = useState<string>(() => {
    const other = fundAccounts.find((a) => a.id !== defaultAccountId);
    return other?.id ?? "";
  });
  const [defaultExpenseId, setDefaultExpenseId] = useState<string>(() => expenseCats[0]?.id ?? "");
  const [defaultIncomeId, setDefaultIncomeId] = useState<string>(() => incomeCats[0]?.id ?? "");

  const [filename, setFilename] = useState("");
  const [rawText, setRawText] = useState("");
  const [preset, setPreset] = useState<CsvPreset>("wechat");
  const [headers, setHeaders] = useState<string[]>([]);
  const [genericMap, setGenericMap] = useState<GenericColumnMap>({
    dateCol: 0,
    descriptionCol: 1,
    amountCol: 2,
    incomeCol: -1,
    expenseCol: -1,
    directionCol: -1,
    categoryCol: -1,
  });
  const [rows, setRows] = useState<EditableImportRow[]>([]);
  const [skippedInvalid, setSkippedInvalid] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");

  const activeCurrency = useMemo(() => {
    const acc = fundAccounts.find((a) => a.id === defaultAccountId);
    return acc?.currency ?? baseCurrency;
  }, [fundAccounts, defaultAccountId, baseCurrency]);

  async function parseAndDecorate(
    text: string,
    overridePreset?: CsvPreset,
    overrideMap?: GenericColumnMap,
  ) {
    setParsing(true);
    setError("");
    try {
      const parsed = parseStatementCsv(text, activeCurrency, {
        preset: overridePreset,
        genericMap: overrideMap,
      });
      setPreset(parsed.preset);
      setHeaders(parsed.headers);
      setGenericMap(parsed.genericMap);
      setSkippedInvalid(parsed.skippedInvalidCount);

      let decoratedRows = parsed.rows;
      if (parsed.rows.length > 0) {
        const dates = parsed.rows.map((r) => r.entryDate).sort();
        const fromDate = dates[0]!;
        const toDate = dates[dates.length - 1]!;
        try {
          const existing = await api<Bootstrap["entries"]>(
            "entries?" + new URLSearchParams({ fromDate, toDate, limit: "200" }),
          );
          const digests = existing.map((e) => ({
            entryDate: e.entryDate,
            intentType: e.intentType,
            amountMinor: entryTotalMinor(e),
          }));
          decoratedRows = markDuplicateImportRows(parsed.rows, digests);
        } catch {
          // Non-fatal: proceed without duplicate hints if lookup fails.
        }
      }

      const editable: EditableImportRow[] = decoratedRows.map((r) => {
        const guessedCat =
          r.kind === "INCOME"
            ? guessCategoryAccountId(r, incomeCats, defaultIncomeId)
            : guessCategoryAccountId(r, expenseCats, defaultExpenseId);
        return {
          ...r,
          accountId: defaultAccountId,
          categoryId: guessedCat,
          transferToId: defaultTransferToId || fundAccounts.find((a) => a.id !== defaultAccountId)?.id || "",
        };
      });
      setRows(editable);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  }

  async function onPickFile(file?: File) {
    if (!file) return;
    setFilename(file.name);
    setError("");
    try {
      const buf = await file.arrayBuffer();
      const text = decodeCsvBytes(new Uint8Array(buf));
      setRawText(text);
      await parseAndDecorate(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function applyDefaultAccount(nextId: string) {
    setDefaultAccountId(nextId);
    setRows((prev) => prev.map((r) => ({ ...r, accountId: nextId })));
  }

  function applyDefaultExpenseCategory(nextId: string) {
    setDefaultExpenseId(nextId);
    setRows((prev) =>
      prev.map((r) => (r.kind === "EXPENSE" ? { ...r, categoryId: nextId } : r)),
    );
  }

  function applyDefaultIncomeCategory(nextId: string) {
    setDefaultIncomeId(nextId);
    setRows((prev) =>
      prev.map((r) => (r.kind === "INCOME" ? { ...r, categoryId: nextId } : r)),
    );
  }

  function updateRow(id: string, patch: Partial<EditableImportRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function toggleAllValid(select: boolean) {
    setRows((prev) =>
      prev.map((r) => {
        if (!select) return { ...r, selected: false };
        return { ...r, selected: !r.skipReason };
      }),
    );
  }

  const stats = useMemo(() => {
    let selectedCount = 0;
    let expenseTotal = 0;
    let incomeTotal = 0;
    let duplicateCount = 0;
    let skippedNeutral = 0;
    for (const r of rows) {
      if (r.possibleDuplicate) duplicateCount += 1;
      if (r.skipReason === "neutral" || r.skipReason === "closed_or_refunded") skippedNeutral += 1;
      if (!r.selected) continue;
      selectedCount += 1;
      if (r.kind === "EXPENSE") expenseTotal += r.amountMinor;
      if (r.kind === "INCOME") incomeTotal += r.amountMinor;
    }
    return { selectedCount, expenseTotal, incomeTotal, duplicateCount, skippedNeutral };
  }, [rows]);

  async function submitImport() {
    const picked = rows.filter((r) => r.selected);
    if (picked.length === 0) {
      setError(t("Select at least one row to import."));
      return;
    }
    setImporting(true);
    setError("");
    try {
      const intents: Intent[] = [];
      for (const r of picked) {
        if (!r.accountId) throw new Error(t("Choose an account for every selected row."));
        const desc = r.description.trim() || t("Imported transaction");
        if (r.kind === "EXPENSE") {
          if (!r.categoryId) throw new Error(t("Choose a category for every selected row."));
          intents.push({
            type: "EXPENSE",
            entryDate: r.entryDate,
            description: desc,
            paymentAccountId: r.accountId,
            expenseAccountId: r.categoryId,
            amountMinor: r.amountMinor,
          });
        } else if (r.kind === "INCOME") {
          if (!r.categoryId) throw new Error(t("Choose a category for every selected row."));
          intents.push({
            type: "INCOME",
            entryDate: r.entryDate,
            description: desc,
            receiptAccountId: r.accountId,
            incomeAccountId: r.categoryId,
            amountMinor: r.amountMinor,
          });
        } else {
          if (!r.transferToId || r.transferToId === r.accountId) {
            throw new Error(t("Transfer rows require two distinct accounts."));
          }
          intents.push({
            type: "TRANSFER",
            entryDate: r.entryDate,
            description: desc,
            fromAccountId: r.accountId,
            toAccountId: r.transferToId,
            amountMinor: r.amountMinor,
          });
        }
      }

      // Chunk in batches of 200 to stay well under the 500/request server limit.
      let totalImported = 0;
      for (let i = 0; i < intents.length; i += 200) {
        const chunk = intents.slice(i, i + 200);
        const res = await api<{ count: number }>("intents/batch", { items: chunk });
        totalImported += res.count;
      }
      done({ key: "Imported {value} transactions.", value: totalImported });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  const colOptions = [
    { value: "-1", label: t("Unused") },
    ...headers.map((h, i) => ({ value: String(i), label: `${i + 1}. ${h || "(empty)"}` })),
  ];

  const accountOptions = fundAccounts.map((a) => ({
    value: a.id,
    label: accountName(a),
    meta: a.currency,
  }));
  const expenseOptions = expenseCats.map((c) => ({ value: c.id, label: accountName(c) }));
  const incomeOptions = incomeCats.map((c) => ({ value: c.id, label: accountName(c) }));

  return (
    <Modal
      title={t("Import Statement CSV")}
      close={() => !importing && close()}
      preventBackdropClose={importing || rows.length > 0}
      preventBackClose={importing}
      className="csv-import-modal"
    >
      <div className="csv-import-body">
        <p className="sub">
          {t(
            "Supports WeChat Pay CSV, Alipay CSV (auto-detects UTF-8 / GBK encoding), and custom generic bank CSVs with automatic duplicate detection.",
          )}
        </p>

        <div className="csv-upload-bar">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv,text/plain"
            className="sr-only"
            onChange={(e) => void onPickFile(e.target.files?.[0])}
          />
          <button
            type="button"
            className="secondary"
            disabled={parsing || importing}
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={15} />
            {filename ? filename : t("Choose CSV file")}
          </button>
          {rawText && (
            <div className="csv-preset-pills" role="group" aria-label={t("CSV format")}>
              {(
                [
                  ["wechat", "WeChat Pay"],
                  ["alipay", "Alipay"],
                  ["generic", "Generic CSV"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="filter-pill"
                  aria-pressed={preset === key}
                  disabled={parsing || importing}
                  onClick={() => void parseAndDecorate(rawText, key)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          )}
        </div>

        {rawText && preset === "generic" && headers.length > 0 && (
          <div className="csv-map-grid">
            <label>
              {t("Date column")}
              <Select
                value={String(genericMap.dateCol)}
                onChange={(v) => {
                  const next = { ...genericMap, dateCol: Number(v) };
                  setGenericMap(next);
                  void parseAndDecorate(rawText, "generic", next);
                }}
                options={colOptions.filter((o) => o.value !== "-1")}
              />
            </label>
            <label>
              {t("Amount column")}
              <Select
                value={String(genericMap.amountCol)}
                onChange={(v) => {
                  const next = { ...genericMap, amountCol: Number(v), incomeCol: -1, expenseCol: -1 };
                  setGenericMap(next);
                  void parseAndDecorate(rawText, "generic", next);
                }}
                options={colOptions.filter((o) => o.value !== "-1")}
              />
            </label>
            <label>
              {t("Description column")}
              <Select
                value={String(genericMap.descriptionCol)}
                onChange={(v) => {
                  const next = { ...genericMap, descriptionCol: Number(v) };
                  setGenericMap(next);
                  void parseAndDecorate(rawText, "generic", next);
                }}
                options={colOptions}
              />
            </label>
            <label>
              {t("Direction column (optional)")}
              <Select
                value={String(genericMap.directionCol)}
                onChange={(v) => {
                  const next = { ...genericMap, directionCol: Number(v) };
                  setGenericMap(next);
                  void parseAndDecorate(rawText, "generic", next);
                }}
                options={colOptions}
              />
            </label>
          </div>
        )}

        {rows.length > 0 && (
          <>
            <div className="csv-defaults-grid">
              <label>
                {t("Account for imported rows")}
                <Select value={defaultAccountId} onChange={applyDefaultAccount} options={accountOptions} />
              </label>
              <label>
                {t("Default expense category")}
                <Select
                  value={defaultExpenseId}
                  onChange={applyDefaultExpenseCategory}
                  options={expenseOptions}
                />
              </label>
              <label>
                {t("Default income category")}
                <Select value={defaultIncomeId} onChange={applyDefaultIncomeCategory} options={incomeOptions} />
              </label>
            </div>

            <div className="csv-summary-strip">
              <div className="csv-summary-stats">
                <span>
                  {t("Selected")} <strong>{stats.selectedCount}</strong> / {rows.length}
                </span>
                {stats.expenseTotal > 0 && (
                  <span>
                    {t("Expense")} <strong>{decimalAmount(stats.expenseTotal, activeCurrency)} {activeCurrency}</strong>
                  </span>
                )}
                {stats.incomeTotal > 0 && (
                  <span>
                    {t("Income")} <strong>+{decimalAmount(stats.incomeTotal, activeCurrency)} {activeCurrency}</strong>
                  </span>
                )}
                {stats.duplicateCount > 0 && (
                  <span className="csv-badge-warn">
                    {t("{value} possible duplicates unchecked", stats.duplicateCount)}
                  </span>
                )}
                {skippedInvalid > 0 && (
                  <span className="sub">{t("{value} non-transaction rows skipped", skippedInvalid)}</span>
                )}
              </div>
              <div className="csv-select-actions">
                <button type="button" className="text-btn" onClick={() => toggleAllValid(true)}>
                  {t("Select non-duplicate")}
                </button>
                <button type="button" className="text-btn" onClick={() => toggleAllValid(false)}>
                  {t("Clear selection")}
                </button>
              </div>
            </div>

            <div className="csv-preview-wrap">
              <table className="csv-preview-table">
                <thead>
                  <tr>
                    <th className="csv-col-check">
                      <span className="sr-only">{t("Select")}</span>
                    </th>
                    <th>{t("Date")}</th>
                    <th>{t("Type")}</th>
                    <th>{t("Amount")}</th>
                    <th>{t("Category / Target")}</th>
                    <th>{t("Description")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className={
                        !row.selected
                          ? "csv-row-dim"
                          : row.possibleDuplicate
                            ? "csv-row-dup"
                            : undefined
                      }
                    >
                      <td className="csv-col-check">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          onChange={(e) => updateRow(row.id, { selected: e.target.checked })}
                        />
                      </td>
                      <td className="csv-col-date">{row.entryDate}</td>
                      <td>
                        <select
                          className="csv-inline-select"
                          value={row.kind}
                          onChange={(e) => {
                            const nextKind = e.target.value as ImportRowKind;
                            updateRow(row.id, {
                              kind: nextKind,
                              categoryId:
                                nextKind === "INCOME"
                                  ? defaultIncomeId
                                  : nextKind === "EXPENSE"
                                    ? defaultExpenseId
                                    : row.categoryId,
                            });
                          }}
                        >
                          <option value="EXPENSE">{t("Expense")}</option>
                          <option value="INCOME">{t("Income")}</option>
                          <option value="TRANSFER">{t("Transfer")}</option>
                        </select>
                      </td>
                      <td className="csv-col-amt">
                        <strong className={row.kind === "INCOME" ? "positive" : undefined}>
                          {row.kind === "INCOME" ? "+" : ""}
                          {activeCurrency === baseCurrency
                            ? money(row.amountMinor)
                            : `${decimalAmount(row.amountMinor, activeCurrency)} ${activeCurrency}`}
                        </strong>
                        {row.skipReason === "duplicate" && (
                          <span className="csv-tag-dup">{t("Duplicate?")}</span>
                        )}
                        {row.skipReason === "neutral" && (
                          <span className="csv-tag-muted">{t("Neutral")}</span>
                        )}
                        {row.skipReason === "closed_or_refunded" && (
                          <span className="csv-tag-muted">{t("Closed/Refunded")}</span>
                        )}
                      </td>
                      <td>
                        {row.kind === "TRANSFER" ? (
                          <select
                            className="csv-inline-select"
                            value={row.transferToId}
                            onChange={(e) => updateRow(row.id, { transferToId: e.target.value })}
                          >
                            {fundAccounts
                              .filter((a) => a.id !== row.accountId)
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  → {accountName(a)}
                                </option>
                              ))}
                          </select>
                        ) : (
                          <select
                            className="csv-inline-select"
                            value={row.categoryId}
                            onChange={(e) => updateRow(row.id, { categoryId: e.target.value })}
                          >
                            {(row.kind === "INCOME" ? incomeCats : expenseCats).map((c) => (
                              <option key={c.id} value={c.id}>
                                {accountName(c)}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        <input
                          type="text"
                          className="csv-inline-input"
                          value={row.description}
                          onChange={(e) => updateRow(row.id, { description: e.target.value })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {!rawText && (
          <div className="csv-empty-hint">
            <FileSpreadsheet size={24} />
            <p>{t("Select a WeChat Pay, Alipay, or bank CSV file to preview transactions before importing.")}</p>
          </div>
        )}

        {rawText && !parsing && rows.length === 0 && (
          <Alert>{t("No valid transactions found in this CSV. Try switching format or column mapping.")}</Alert>
        )}

        {error && <Alert>{error}</Alert>}

        <div className="form-actions">
          <button type="button" className="secondary" disabled={importing} onClick={close}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={importing || stats.selectedCount === 0}
            onClick={() => void submitImport()}
          >
            <Check size={15} />
            {importing
              ? t("Importing…")
              : t("Import {value} transactions", stats.selectedCount)}
          </button>
        </div>
      </div>
    </Modal>
  );
}
