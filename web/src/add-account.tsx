import { useState } from "react";
import { api, minorUnits } from "./data";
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

export function AddAccount({ close, done }: { close: () => void; done: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preset, setPreset] = useState("SINGLE");
  const global = ["NO_MARKUP", "STANDARD", "CUSTOM"].includes(preset);
  return (
    <Modal title={t("Add Card / Account")} close={close}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          setError("");
          setBusy(true);
          try {
            await api("accounts", {
              name: String(fields.get("name")).trim(),
              subtype: fields.get("subtype"),
              ...(global
                ? {
                    cardTemplate: "GLOBAL_CNY",
                    currency: "CNY",
                    fxMarkupBps:
                      preset === "CUSTOM"
                        ? minorUnits(String(fields.get("markup")), "CNY")
                        : preset === "STANDARD"
                          ? 150
                          : 0,
                  }
                : preset === "MULTI_POCKET"
                  ? {
                      cardTemplate: preset,
                      walletGroup: String(fields.get("name")).trim(),
                      currencies: String(fields.get("currencies"))
                        .toUpperCase()
                        .trim()
                        .split(/[\s,]+/)
                        .filter(Boolean),
                    }
                  : { cardTemplate: "SINGLE", currency: String(fields.get("currency")).toUpperCase() }),
            });
            done();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {t("Template")}
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="SINGLE">{t("Single Currency")}</option>
            <option value="NO_MARKUP">{t("Global Card (Original CCY + CNY Settlement)")}</option>
            <option value="STANDARD">{t("Global CNY Card · Standard Foreign (1.5%)")}</option>
            <option value="CUSTOM">{t("Global CNY Card · Custom markup")}</option>
            <option value="MULTI_POCKET">{t("Multi-Currency Wallet")}</option>
          </select>
        </label>
        <label>
          {t(preset === "MULTI_POCKET" ? "Wallet group name" : "Account name")}
          <input autoFocus name="name" required pattern=".*\S.*" />
        </label>
        <label>
          {t("Account type")}
          <select
            name="subtype"
            key={preset}
            defaultValue={global ? "CREDIT" : preset === "MULTI_POCKET" ? "CHECKING" : "CASH"}
          >
            {Object.entries(roles)
              .filter(([key]) =>
                global
                  ? ["CREDIT", "CHECKING", "CASH", "SAVING"].includes(key)
                  : preset !== "MULTI_POCKET" || !key.startsWith("OPERATING"),
              )
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {t(label)}
                </option>
              ))}
          </select>
        </label>
        {preset === "CUSTOM" && (
          <label>
            {t("FX markup (%)")}
            <input name="markup" required type="number" min="0" step="0.01" />
          </label>
        )}
        {preset === "MULTI_POCKET" && (
          <label>
            {t("Wallet currencies")}
            <input name="currencies" required placeholder="USD, THB, SGD" />
          </label>
        )}
        {preset === "SINGLE" && (
          <label>
            {t("Account currency")}
            <input name="currency" required defaultValue="CNY" pattern="[A-Za-z]{3}" maxLength={3} />
          </label>
        )}
        {error && <Alert>{error}</Alert>}
        <button className="primary" disabled={busy}>
          {t(busy ? "Saving…" : "Create account")}
        </button>
      </Form>
    </Modal>
  );
}
