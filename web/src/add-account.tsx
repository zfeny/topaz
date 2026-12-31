import { useState } from "react";
import { api, type Account } from "./data";
import { useI18n } from "./i18n";
import { Alert, Form, Modal, Select } from "./ui";

const roles = {
  CASH: "Cash",
  CHECKING: "Checking",
  SAVING: "Saving",
  CREDIT: "Credit cards",
  LOAN: "Loans & mortgages",
  RECEIVABLE: "Receivable",
  INVESTMENT: "Investment",
  OPERATING_EXPENSE: "Expenses",
  OPERATING_INCOME: "Income categories",
} as const;

const COMMON_CURRENCIES = [
  "CNY",
  "USD",
  "THB",
  "HKD",
  "EUR",
  "JPY",
  "GBP",
  "SGD",
  "IDR",
  "AUD",
  "CAD",
  "CHF",
  "KRW",
  "TWD",
  "MYR",
  "VND",
  "PHP",
  "NZD",
] as const;

export function AddAccount({
  accounts = [],
  defaultSubtype = "CASH",
  close,
  done,
}: {
  accounts?: Account[];
  defaultSubtype?: string;
  close: () => void;
  done: (createdIds?: string[], isCategory?: boolean) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preset, setPreset] = useState("SINGLE");
  const [subtype, setSubtype] = useState(defaultSubtype);
  const [parentId, setParentId] = useState("");
  const [includeInLiquid, setIncludeInLiquid] = useState(true);
  const currencyOptions = [...new Set([baseCurrency, ...COMMON_CURRENCIES])];

  const isCategory = subtype === "OPERATING_EXPENSE" || subtype === "OPERATING_INCOME";
  const isLoan = subtype === "LOAN";
  const effectivePreset = isCategory || isLoan ? "SINGLE" : preset;
  const global = !isCategory && !isLoan && ["NO_MARKUP", "STANDARD", "CUSTOM"].includes(effectivePreset);
  const canToggleLiquid = ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(subtype);
  const parentCandidates = isCategory
    ? accounts.filter((a) => !a.isArchived && a.subtype === subtype && !a.parentId)
    : [];

  return (
    <Modal title={t(isCategory ? "Add category" : "Add Card / Account")} close={close} preventBackdropClose={busy} preventBackClose={busy}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          setError("");
          setBusy(true);
          try {
            const res = await api<Account | Account[]>("accounts", {
              name: String(fields.get("name")).trim(),
              subtype,
              ...(isCategory && parentId ? { parentId } : {}),
              ...(canToggleLiquid ? { includeInLiquid } : {}),
              ...(isCategory
                ? { cardTemplate: "SINGLE", currency: baseCurrency }
                : global
                  ? {
                      cardTemplate: "GLOBAL_BASE",
                      currency: baseCurrency,
                      fxMarkupBps:
                        effectivePreset === "CUSTOM"
                          ? Math.round(Number(fields.get("markup")) * 100)
                          : effectivePreset === "STANDARD"
                            ? 150
                            : 0,
                    }
                  : effectivePreset === "MULTI_POCKET"
                    ? {
                        cardTemplate: effectivePreset,
                        walletGroup: String(fields.get("name")).trim(),
                        currencies: String(fields.get("currencies"))
                          .toUpperCase()
                          .trim()
                          .split(/[\s,]+/)
                          .filter(Boolean),
                      }
                    : { cardTemplate: "SINGLE", currency: String(fields.get("currency")).toUpperCase() }),
            });
            const ids = Array.isArray(res) ? res.map((a) => a.id) : res?.id ? [res.id] : [];
            done(ids, isCategory);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {t("Account type")}
          <Select
            name="subtype"
            value={subtype}
            ariaLabel={t("Account type")}
            onChange={(next) => {
              setSubtype(next);
              setParentId("");
              if (next === "OPERATING_EXPENSE" || next === "OPERATING_INCOME" || next === "LOAN") {
                setPreset("SINGLE");
              } else if (global && !["CREDIT", "CHECKING", "CASH", "SAVING"].includes(next)) {
                setPreset("SINGLE");
              }
            }}
            options={Object.entries(roles).map(([key, label]) => ({
              value: key,
              label: t(label),
            }))}
          />
        </label>
        {!isCategory && !isLoan && (
          <label>
            {t("Template")}
            <Select
              value={preset}
              ariaLabel={t("Template")}
              onChange={(next) => {
                setPreset(next);
                const nextGlobal = ["NO_MARKUP", "STANDARD", "CUSTOM"].includes(next);
                if (nextGlobal && !["CREDIT", "CHECKING", "CASH", "SAVING"].includes(subtype)) {
                  setSubtype("CREDIT");
                }
              }}
              options={[
                { value: "SINGLE", label: t("Single Currency") },
                { value: "NO_MARKUP", label: t("Global Card (Original CCY + {value} Settlement)", baseCurrency) },
                { value: "STANDARD", label: t("Global {value} Card · Standard Foreign (1.5%)", baseCurrency) },
                { value: "CUSTOM", label: t("Global {value} Card · Custom markup", baseCurrency) },
                { value: "MULTI_POCKET", label: t("Multi-Currency Wallet") },
              ]}
            />
          </label>
        )}
        <label>
          {t(effectivePreset === "MULTI_POCKET" ? "Wallet group name" : isCategory ? "Category name" : "Account name")}
          <input name="name" required pattern=".*\S.*" />
        </label>
        {isCategory && (
          <label>
            {t("Parent category")}
            <Select
              name="parentId"
              value={parentId}
              onChange={setParentId}
              ariaLabel={t("Parent category")}
              options={[
                { value: "", label: t("None (top-level)") },
                ...parentCandidates.map((p) => ({ value: p.id, label: accountName(p) })),
              ]}
            />
          </label>
        )}
        {isLoan && (
          <small className="field-hint">
            {t("Long-term debt such as a mortgage or auto loan. Excluded from liquid runway; reduces net worth.")}
          </small>
        )}
        {canToggleLiquid && (
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={includeInLiquid}
              onChange={(e) => setIncludeInLiquid(e.target.checked)}
            />
            <span>{t("Include in liquid net worth")}</span>
          </label>
        )}
        {effectivePreset === "CUSTOM" && (
          <label>
            {t("FX markup (%)")}
            <input name="markup" required type="number" inputMode="decimal" min="0" step="0.01" />
          </label>
        )}
        {effectivePreset === "MULTI_POCKET" && (
          <label>
            {t("Wallet currencies")}
            <input name="currencies" required placeholder="USD, THB, SGD" />
          </label>
        )}
        {!isCategory && effectivePreset === "SINGLE" && (
          <label>
            {t("Account currency")}
            <Select
              name="currency"
              defaultValue={baseCurrency}
              ariaLabel={t("Account currency")}
              options={currencyOptions.map((code) => ({ value: code, label: code }))}
            />
          </label>
        )}
        {error && <Alert>{error}</Alert>}
        <button className="primary full-mobile-btn" disabled={busy}>
          {t(busy ? "Saving…" : isCategory ? "Create category" : "Create account")}
        </button>
      </Form>
    </Modal>
  );
}
