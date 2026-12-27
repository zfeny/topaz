import { useState } from "react";
import { api, minorUnits, type Account } from "./data";
import { useI18n } from "./i18n";
import { Alert, Form, Modal } from "./ui";

const roles = {
  CASH: "Cash",
  CHECKING: "Checking",
  SAVING: "Saving",
  CREDIT: "Credit cards",
  RECEIVABLE: "Receivable",
  INVESTMENT: "Investment",
  OPERATING_EXPENSE: "Expenses",
  OPERATING_INCOME: "Income",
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
  const { t, accountName } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preset, setPreset] = useState("SINGLE");
  const [subtype, setSubtype] = useState(defaultSubtype);
  const [parentId, setParentId] = useState("");
  const [includeInLiquid, setIncludeInLiquid] = useState(true);

  const isCategory = subtype === "OPERATING_EXPENSE" || subtype === "OPERATING_INCOME";
  const effectivePreset = isCategory ? "SINGLE" : preset;
  const global = !isCategory && ["NO_MARKUP", "STANDARD", "CUSTOM"].includes(effectivePreset);
  const canToggleLiquid = ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(subtype);
  const parentCandidates = isCategory
    ? accounts.filter((a) => !a.isArchived && a.subtype === subtype && !a.parentId)
    : [];

  return (
    <Modal title={t(isCategory ? "Add category" : "Add Card / Account")} close={close} preventBackdropClose={busy}>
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
                ? { cardTemplate: "SINGLE", currency: "CNY" }
                : global
                  ? {
                      cardTemplate: "GLOBAL_CNY",
                      currency: "CNY",
                      fxMarkupBps:
                        effectivePreset === "CUSTOM"
                          ? minorUnits(String(fields.get("markup")), "CNY")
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
          <select
            name="subtype"
            value={subtype}
            onChange={(e) => {
              const next = e.target.value;
              setSubtype(next);
              setParentId("");
              if (next === "OPERATING_EXPENSE" || next === "OPERATING_INCOME") {
                setPreset("SINGLE");
              } else if (global && !["CREDIT", "CHECKING", "CASH", "SAVING"].includes(next)) {
                setPreset("SINGLE");
              }
            }}
          >
            {Object.entries(roles).map(([key, label]) => (
              <option key={key} value={key}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        {!isCategory && (
          <label>
            {t("Template")}
            <select
              value={preset}
              onChange={(e) => {
                const next = e.target.value;
                setPreset(next);
                const nextGlobal = ["NO_MARKUP", "STANDARD", "CUSTOM"].includes(next);
                if (nextGlobal && !["CREDIT", "CHECKING", "CASH", "SAVING"].includes(subtype)) {
                  setSubtype("CREDIT");
                }
              }}
            >
              <option value="SINGLE">{t("Single Currency")}</option>
              <option value="NO_MARKUP">{t("Global Card (Original CCY + CNY Settlement)")}</option>
              <option value="STANDARD">{t("Global CNY Card · Standard Foreign (1.5%)")}</option>
              <option value="CUSTOM">{t("Global CNY Card · Custom markup")}</option>
              <option value="MULTI_POCKET">{t("Multi-Currency Wallet")}</option>
            </select>
          </label>
        )}
        <label>
          {t(effectivePreset === "MULTI_POCKET" ? "Wallet group name" : isCategory ? "Category name" : "Account name")}
          <input name="name" required pattern=".*\S.*" />
        </label>
        {isCategory && (
          <label>
            {t("Parent category")}
            <select name="parentId" value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">{t("None (top-level)")}</option>
              {parentCandidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {accountName(p)}
                </option>
              ))}
            </select>
          </label>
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
            <select name="currency" defaultValue="CNY">
              {COMMON_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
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
