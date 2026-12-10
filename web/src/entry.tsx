import { convert } from "../../src/shared/money";
import { useState, type FormEvent } from "react";
import { ArrowRight, Repeat2 } from "lucide-react";
import type { Intent } from "../../src/engine/intents";
import { intentSchema } from "../../src/inputs";
import {
  api,
  fraction,
  funds,
  minorUnits,
  payment,
  today,
  useLoad,
  type Account,
  type Entry,
  type ValuedAsset,
} from "./data";
import { useI18n, type Notice } from "./i18n";
import { Form, Alert } from "./ui";

const spendCurrencies = [...new Set(["CNY", "THB", "USD", "IDR", "SGD", "AED", ...Intl.supportedValuesOf("currency")])];

const tabs = {
  EXPENSE: "Expense",
  INCOME: "Income",
  TRANSFER: "Transfer",
  ASSET_BUY: "Buy Asset",
  INVEST_REVALUE: "Revalue Invest",
  OPENING: "Opening",
} as const;
type Tab = keyof typeof tabs;
type Action = Tab | "ASSET_DISPOSE";
type Props = { accounts: Account[]; initialAccount?: Account; done: (message: Notice) => void };
export function QuickEntry({ initialTab = "EXPENSE", ...props }: Props & { initialTab?: Tab }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <section className="panel form-panel">
      <div className="tabs" aria-label={t("Entry type")}>
        {(Object.keys(tabs) as Tab[]).map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {t(tabs[k])}
          </button>
        ))}
      </div>
      <EntryForm key={tab} action={tab} {...props} />
    </section>
  );
}
function choose(list: Account[], id: string) {
  return list.find((a) => a.id === id) ?? list[0];
}
function AccountSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Account[];
  value?: Account;
  onChange: (id: string) => void;
}) {
  const { t, accountName } = useI18n();
  return (
    <label>
      {label}
      <select required value={value?.id ?? ""} onChange={(e) => onChange(e.target.value)}>
        {!options.length && <option value="">{t("No eligible accounts")}</option>}
        {options.map((a) => (
          <option key={a.id} value={a.id}>
            {accountName(a)} · {a.currency}
          </option>
        ))}
      </select>
    </label>
  );
}
type FormProps = Props & { action: Action; asset?: ValuedAsset; initialEntry?: Entry };

function decimalAmount(minor: number, currency: string) {
  const digits = fraction(currency);
  if (!digits) return String(minor);
  const amount = String(Math.abs(minor)).padStart(digits + 1, "0");
  return (minor < 0 ? "-" : "") + amount.slice(0, -digits) + "." + amount.slice(-digits);
}

function editFields(entry: Entry, action: Action, accounts: Account[]) {
  const parsed = intentSchema.safeParse(JSON.parse(entry.sourceIntentJson));
  if (!parsed.success || parsed.data.type !== action || action !== entry.intentType)
    throw new Error("Invalid saved entry intent.");
  const intent = parsed.data;
  let primaryId: string | undefined, otherId: string | undefined, amountMinor: number;
  switch (intent.type) {
    case "EXPENSE":
    case "ASSET_BUY":
      primaryId = intent.paymentAccountId;
      if (intent.type === "EXPENSE") otherId = intent.expenseAccountId;
      amountMinor = intent.spentAmountMinor ?? intent.amountMinor!;
      break;
    case "INCOME":
      primaryId = intent.receiptAccountId;
      otherId = intent.incomeAccountId;
      amountMinor = intent.amountMinor;
      break;
    case "TRANSFER":
      primaryId = intent.fromAccountId;
      otherId = intent.toAccountId;
      amountMinor = intent.amountMinor;
      break;
    case "INVEST_REVALUE":
      primaryId = intent.accountId;
      amountMinor = intent.targetMarketValueMinor;
      break;
    case "OPENING":
      if (intent.kind === "ASSET") {
        amountMinor = intent.asset.purchasePriceMinor;
      } else {
        primaryId = intent.accountId;
        amountMinor = intent.amountMinor;
      }
      break;
    case "ASSET_DISPOSE":
      throw new Error("Invalid saved entry intent.");
  }
  const accountCurrency = (id?: string) => {
    if (!id) return;
    const account = accounts.find(a => a.id === id);
    if (!account) throw new Error("Account not found");
    return account.currency;
  };
  const primaryCurrency = accountCurrency(primaryId), otherCurrency = accountCurrency(otherId);
  const spentCurrency = "spentCurrency" in intent ? intent.spentCurrency : undefined;
  const currency = intent.type === "INVEST_REVALUE" || !primaryId ? "CNY" : spentCurrency ?? primaryCurrency!;
  return {
    primaryId, otherId, primaryCurrency, otherCurrency, spentCurrency,
    amount: decimalAmount(amountMinor, currency),
    entryDate: intent.entryDate, description: intent.description, tags: intent.tags,
    kind: intent.type === "OPENING" ? intent.kind : undefined,
    asset: "asset" in intent ? intent.asset : undefined,
    purchaseDate: intent.type === "OPENING" && intent.kind === "ASSET" ? intent.asset.purchaseDate : undefined,
    fxRate: "fxRate" in intent ? intent.fxRate : undefined,
    toFxRate: intent.type === "TRANSFER" ? intent.toFxRate : undefined,
    actual: "actualBaseAmountMinor" in intent && intent.actualBaseAmountMinor !== undefined
      ? decimalAmount(intent.actualBaseAmountMinor, "CNY") : undefined,
  };
}

export function EntryForm(props: FormProps) {
  let saved;
  try {
    if (props.initialEntry) saved = editFields(props.initialEntry, props.action, props.accounts);
  } catch (err) {
    return <Alert>{(err as Error).message}</Alert>;
  }
  return <EntryFields {...props} saved={saved} />;
}

function EntryFields({
  accounts,
  done,
  action,
  asset,
  initialAccount,
  initialEntry,
  saved,
}: FormProps & { saved?: ReturnType<typeof editFields> }) {
  const { t } = useI18n();
  const [primaryId, setPrimary] = useState(() => {
    if (saved?.primaryId) return saved.primaryId;
    if (initialAccount && funds(initialAccount)) return initialAccount.id;
    return localStorage.getItem("topaz.defaultPaymentAccountId") || "cash";
  });
  const [otherId, setOther] = useState(saved?.otherId ?? (initialAccount && !funds(initialAccount) ? initialAccount.id : ""));
  const [day, setDay] = useState(saved?.entryDate ?? today()),
    [kind, setKind] = useState<string>(saved?.kind ?? "ACCOUNT");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const historical = action === "OPENING" && kind === "ASSET";
  const assetTerms = historical || action === "ASSET_BUY";
  const primaryList = accounts.filter((a) =>
    a.id === saved?.primaryId || (action === "INVEST_REVALUE"
      ? !a.isArchived && a.subtype === "INVESTMENT"
      : action === "ASSET_BUY" || action === "ASSET_DISPOSE"
        ? payment(a)
        : funds(a)),
  );
  const primary = choose(primaryList, primaryId);
  const [spendCurrency, setSpendCurrency] = useState(saved?.spentCurrency ?? "CNY");
  const [enteredAmount, setEnteredAmount] = useState(saved?.amount ?? "");
  const canChooseSpend = (action === "EXPENSE" || action === "ASSET_BUY") && primary?.currency === "CNY";
  const foreignSpend = canChooseSpend && spendCurrency !== "CNY";
  const availableCurrencies = [...new Set(primaryList.map((a) => a.currency))];
  const secondaryList = accounts.filter(
    (a) =>
      (!a.isArchived || a.id === saved?.otherId) &&
      (action === "TRANSFER"
        ? (funds(a) || a.id === saved?.otherId) && a.id !== primary?.id
        : action === "EXPENSE"
          ? a.subtype === "OPERATING_EXPENSE" && (!foreignSpend || a.currency === "CNY")
          : a.subtype === "OPERATING_INCOME"),
  );
  const hasOther = ["INCOME", "EXPENSE", "TRANSFER"].includes(action);
  const other = hasOther ? choose(secondaryList, otherId) : undefined;
  const currencies = [
    ...new Set(
      historical ? [] : [
        saved ? undefined : primary?.currency,
        saved ? undefined : other?.currency,
        foreignSpend && !saved?.actual ? spendCurrency : undefined,
      ],
    ),
  ].filter((c): c is string => !!c && c !== "CNY");
  const fx = useLoad([day, ...currencies].join("/"), () =>
    day
      ? Promise.all(
          currencies.map((currency) =>
            api<{ currency: string; rate: number; source: "base" | "cache" | "live" }>(
              "fx/rate?" + new URLSearchParams({ currency, date: day }),
            ),
          ),
        )
      : Promise.resolve([]),
  );
  const denomination =
    historical || action === "INVEST_REVALUE" ? "CNY" : foreignSpend ? spendCurrency : primary?.currency;
  const title = initialEntry ? "Save changes" : action === "ASSET_DISPOSE" ? "Record sale" : "Save entry";
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const field = (name: string) => String(data.get(name));
    setError("");
    setBusy(true);
    try {
      if (!denomination || (!historical && !primary) || (hasOther && !other))
        throw new Error("Choose the accounts for this entry.");
      const amount = minorUnits(field("amount"), denomination);
      if (action === "OPENING" && !historical && amount === 0) throw new Error("Opening balance must be nonzero.");
      const description =
        data.get("description")?.toString().trim() ||
        asset?.name ||
        data.get("name")?.toString().trim() ||
        (action !== "ASSET_DISPOSE" && t(tabs[action]));
      if (!description) throw new Error("Enter a description.");
      const meta = { entryDate: day, description, tags: saved?.tags };
      const fxRate = data.get("fxRate") ? Number(field("fxRate")) : undefined;
      const toFxRate = data.get("toFxRate") ? Number(field("toFxRate")) : undefined;
      const terms = () => ({
        name: field("name").trim(),
        usefulLifeMonths: Number(field("life")),
        salvageValueMinor: minorUnits(field("salvage"), "CNY"),
        deprMethod: field("method") as "STRAIGHT_LINE" | "SYD",
      });
      const spend = foreignSpend
        ? { spentAmountMinor: amount, spentCurrency: spendCurrency,
            actualBaseAmountMinor: data.has("actual") ? minorUnits(field("actual"), "CNY") : undefined }
        : { amountMinor: amount, fxRate };
      let intent: Intent;
      switch (action) {
        case "EXPENSE":
          intent = {
            ...meta,
            type: action,
            paymentAccountId: primary!.id,
            expenseAccountId: other!.id,
            ...spend,
          };
          break;
        case "INCOME":
          intent = {
            ...meta,
            type: action,
            receiptAccountId: primary!.id,
            incomeAccountId: other!.id,
            amountMinor: amount,
            fxRate,
          };
          break;
        case "TRANSFER":
          intent = {
            ...meta,
            type: action,
            fromAccountId: primary!.id,
            toAccountId: other!.id,
            amountMinor: amount,
            fxRate, toFxRate,
          };
          break;
        case "INVEST_REVALUE":
          intent = { ...meta, type: action, accountId: primary!.id, targetMarketValueMinor: amount, fxRate };
          break;
        case "ASSET_BUY":
          intent = { ...meta, type: action, paymentAccountId: primary!.id, ...spend, asset: terms() };
          break;
        case "OPENING":
          intent = historical
            ? {
                ...meta,
                type: action,
                kind: "ASSET",
                openingMonth: day.slice(0, 7),
                asset: { ...terms(), purchaseDate: field("purchaseDate"), purchasePriceMinor: amount },
              }
            : { ...meta, type: action, kind: "ACCOUNT", accountId: primary!.id, amountMinor: amount, fxRate };
          break;
        case "ASSET_DISPOSE":
          await api("assets/" + asset!.id + "/dispose", {
            ...meta,
            receiptAccountId: primary!.id,
            proceedsMinor: amount,
          });
          done("Asset sale recorded.");
          return;
      }
      if (initialEntry) {
        await api("entries/" + initialEntry.id, { method: "PUT", body: intent });
        done("Entry updated.");
      } else {
        await api("intents", intent);
        done("Entry saved.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  let preview: string | undefined;
  const quote = fx?.data?.find((q) => q.currency === spendCurrency);
  if (foreignSpend && quote && enteredAmount) {
    try {
      preview = t(
        "Estimated {value} CNY",
        (
          convert(
            minorUnits(enteredAmount, spendCurrency),
            spendCurrency,
            quote.rate,
            true,
            primary.fxMarkupBps,
          ) / 100
        ).toFixed(2),
      );
    } catch (err) {
      preview = (err as Error).message;
    }
  }
  return (
    <Form className="entry-form" onSubmit={submit}>
      {action === "OPENING" && (
        <label>
          {t("Starting balance for")}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="ACCOUNT">{t("An account")}</option>
            <option value="ASSET">{t("An existing asset")}</option>
          </select>
        </label>
      )}
      {assetTerms && (
        <label>
          {t("Asset name")}
          <input name="name" defaultValue={saved?.asset?.name} required pattern=".*\S.*" placeholder={t("e.g. Laptop")} />
        </label>
      )}
      {!historical && availableCurrencies.length > 1 && (
        <label>
          {t("Account currency")}
          <select
            value={primary?.currency}
            onChange={(e) => setPrimary(primaryList.find((a) => a.currency === e.target.value)!.id)}
          >
            {availableCurrencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      )}
      {canChooseSpend && (
        <label>
          {t("Spend currency")}
          <select value={spendCurrency} onChange={(e) => setSpendCurrency(e.target.value)}>
            {[...new Set([...spendCurrencies, spendCurrency])].map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
      )}
      <div className="form-grid">
        <label>
          {t(
            action === "INVEST_REVALUE"
              ? "Current market value"
              : historical
                ? "Purchase price"
                : action === "ASSET_DISPOSE"
                  ? "Sale proceeds"
                  : "Amount",
          )}{" "}
          ({denomination})
          <input
            name="amount"
            value={enteredAmount}
            onChange={(e) => setEnteredAmount(e.target.value)}
            type="number"
            inputMode="decimal"
            step={denomination ? 10 ** -fraction(denomination) : "any"}
            min={action === "OPENING" && !historical ? undefined : 0}
            placeholder="0.00"
            required
          />
        </label>
        <label>
          {t(historical ? "Opening date" : "Date")}
          <input type="date" value={day} required onChange={(e) => setDay(e.target.value)} />
        </label>
      </div>
      <div className="form-grid">
        {!historical && (
          <AccountSelect
            label={t(
              action === "INCOME" || action === "ASSET_DISPOSE"
                ? "Received into"
                : ["EXPENSE", "ASSET_BUY", "TRANSFER"].includes(action)
                  ? "Paid from"
                  : "Account",
            )}
            options={primaryList.filter((a) => a.currency === primary?.currency)}
            value={primary}
            onChange={setPrimary}
          />
        )}
        {hasOther && (
          <AccountSelect
            label={t(action === "TRANSFER" ? "Move to" : "Category")}
            options={secondaryList}
            value={other}
            onChange={setOther}
          />
        )}
      </div>
      {saved && !historical && !foreignSpend && (
        <div className="form-grid">
          {primary && (primary.currency !== "CNY" || saved.fxRate !== undefined) && (
            <label>
              {t("Exchange rate ({value} to CNY)", primary.currency)}
              <input key={primary.currency} name="fxRate" type="number" min="0" step="any"
                defaultValue={primary.currency === saved.primaryCurrency ? saved.fxRate : undefined}
                placeholder={t("Automatic")} />
            </label>
          )}
          {action === "TRANSFER" && other && (other.currency !== primary?.currency || saved.toFxRate !== undefined) &&
            (other.currency !== "CNY" || saved.toFxRate !== undefined) && (
            <label>
              {t("Destination rate ({value} to CNY)", other.currency)}
              <input key={other.currency} name="toFxRate" type="number" min="0" step="any"
                defaultValue={other.currency === saved.otherCurrency ? saved.toFxRate : undefined}
                placeholder={t("Automatic")} />
            </label>
          )}
        </div>
      )}
      {foreignSpend && saved?.actual !== undefined && (
        <label>
          {t("Bank statement amount (CNY)")}
          <input name="actual" type="number" min=".01" step=".01" required defaultValue={saved.actual} />
        </label>
      )}
      {historical && (
        <label>
          {t("Original purchase date")}
          <input name="purchaseDate" type="date" defaultValue={saved?.purchaseDate} max={day} required />
        </label>
      )}
      {assetTerms && (
        <>
          <div className="form-grid">
            <label>
              {t("Expected use (months)")}
              <input name="life" type="number" defaultValue={saved?.asset?.usefulLifeMonths} min="1" step="1" required />
            </label>
            <label>
              {t("Expected resale value (CNY)")}
              <input name="salvage" type="number" min="0" step=".01" required
                defaultValue={saved?.asset ? decimalAmount(saved.asset.salvageValueMinor, "CNY") : "0"} />
            </label>
          </div>
          <label>
            {t("How it loses value")}
            <select
              name="method"
              defaultValue={saved?.asset?.deprMethod ?? (localStorage.getItem("topaz.defaultDepreciationMethod") || "STRAIGHT_LINE")}
            >
              <option value="STRAIGHT_LINE">{t("Evenly over time")}</option>
              <option value="SYD">{t("More in the early months")}</option>
            </select>
          </label>
        </>
      )}
      <label>
        {t("Description")} <span className="muted">{t("(optional)")}</span>
        <input
          name="description"
          defaultValue={saved?.description}
          placeholder={t(action === "EXPENSE" ? "e.g. Weekly groceries" : "Add a note")}
        />
      </label>
      {currencies.length > 0 &&
        (fx?.error ? (
          <Alert>{fx.error}</Alert>
        ) : (
          <div className="fx">
            <Repeat2 size={16} />
            {fx?.data
              ? fx.data.map((q) => (
                  <span key={q.currency}>
                    1 {q.currency} = {q.rate} CNY · {t(q.source)}
                  </span>
                ))
              : t("Looking up exchange rate…")}
          </div>
        ))}
      {preview && (
        <strong className="estimate" role="status">
          {preview} · {t("{value}% markup", primary!.fxMarkupBps / 100)}
        </strong>
      )}
      {currencies.length > 0 && (
        <small>
          {t("Exchange rate sources")} · <a href="https://www.exchangerate-api.com">ExchangeRate-API</a> · <a href="https://frankfurter.dev">Frankfurter</a>
        </small>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="form-footer">
        <button className="primary" disabled={busy || (!!currencies.length && !fx?.data)}>
          {t(busy ? "Saving…" : title)}
          <ArrowRight size={17} />
        </button>
      </div>
    </Form>
  );
}
