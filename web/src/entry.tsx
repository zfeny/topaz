import { convert } from "../../src/shared/money";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ChevronDown, ChevronUp, Plus, PlusCircle, Repeat2 } from "lucide-react";
import type { Intent } from "../../src/engine/intents";
import { intentSchema } from "../../src/inputs";
import {
  api,
  currencyStep,
  decimalAmount,
  fraction,
  funds,
  minorUnits,
  payment,
  today,
  useLoad,
  type Account,
  type Entry,
  type UserSettings,
  type ValuedAsset,
} from "./data";
import { useI18n, type Notice } from "./i18n";
import { Form, Alert, Select, type SelectOption } from "./ui";

const spendCurrencies = [
  ...new Set(["CNY", "THB", "USD", "IDR", "SGD", "AED", "EUR", "JPY", "HKD", "GBP", ...Intl.supportedValuesOf("currency")]),
];

const primaryTabs = {
  EXPENSE: "Expense",
  INCOME: "Income",
  TRANSFER: "Transfer",
} as const;

const secondaryTabs = {
  ASSET_BUY: "Buy Asset",
  INVEST_REVALUE: "Revalue Invest",
  OPENING: "Opening",
} as const;

const tabs = { ...primaryTabs, ...secondaryTabs } as const;
export type EntryTab = keyof typeof tabs;
export type EntryAction = EntryTab | "ASSET_DISPOSE";

export type EntryDoneMeta = {
  action: EntryAction;
  entryDate: string;
  primaryId?: string;
  entryId?: string;
  assetId?: string;
  proceedsMinor?: number;
  keepOpen?: boolean;
};

export type EntryPrefill = {
  amountMinor?: number;
  description?: string;
  assetName?: string;
  usefulLifeMonths?: number;
  salvageValueMinor?: number;
  excludeFromBudget?: boolean;
  entryDate?: string;
};

type Props = {
  accounts: Account[];
  initialAccount?: Account;
  settings?: UserSettings;
  done: (message: Notice, meta?: EntryDoneMeta) => void;
};

type SharedDraft = {
  amount: string;
  date: string;
  description: string;
};

export function QuickEntry({
  initialTab = "EXPENSE",
  accounts,
  initialAccount,
  settings,
  done,
}: Props & { initialTab?: EntryTab }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<EntryTab>(initialTab);
  const [draft, setDraft] = useState<SharedDraft>({
    amount: "",
    date: today(),
    description: "",
  });

  return (
    <section className="panel form-panel">
      <div className="entry-type-picker">
        <div className="entry-primary-tabs" role="tablist" aria-label={t("Entry type")}>
          {(Object.keys(primaryTabs) as (keyof typeof primaryTabs)[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(primaryTabs[k])}
            </button>
          ))}
        </div>
        <div className="entry-secondary-tabs" role="tablist" aria-label={t("More types")}>
          {(Object.keys(secondaryTabs) as (keyof typeof secondaryTabs)[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(secondaryTabs[k])}
            </button>
          ))}
        </div>
      </div>

      <EntryForm
        action={tab}
        accounts={accounts}
        initialAccount={initialAccount}
        settings={settings}
        sharedDraft={draft}
        onDraftChange={setDraft}
        allowAddAnother
        done={(msg, meta) => {
          if (meta?.keepOpen) {
            setDraft((prev) => ({ ...prev, amount: "", description: "" }));
            requestAnimationFrame(() => {
              window.scrollTo({ top: 0, behavior: "smooth" });
            });
          }
          done(msg, meta);
        }}
      />
    </section>
  );
}

function AccountSelect({
  label,
  options,
  valueId,
  onChange,
  archivedFallback,
}: {
  label: string;
  options: Account[];
  valueId: string;
  onChange: (id: string) => void;
  archivedFallback?: Account;
}) {
  const { t, accountName } = useI18n();
  const grouped = useMemo(() => {
    const map = new Map<string, Account[]>();
    for (const a of options) {
      const list = map.get(a.currency);
      if (list) list.push(a);
      else map.set(a.currency, [a]);
    }
    return Array.from(map.entries());
  }, [options]);

  const showGroups = grouped.length > 1;
  const hasValueInOptions = options.some((a) => a.id === valueId);

  const selectOptions: SelectOption[] = [];
  if (!options.length) {
    selectOptions.push({ value: "", label: t("No eligible accounts"), disabled: true });
  }
  if (!hasValueInOptions && !archivedFallback && options.length > 0) {
    selectOptions.push({ value: "", label: t("Choose the accounts for this entry."), disabled: true });
  }
  if (archivedFallback && !hasValueInOptions) {
    selectOptions.push({
      value: archivedFallback.id,
      label: `${accountName(archivedFallback)} (${t("Archived")})`,
      meta: archivedFallback.currency,
    });
  }
  if (showGroups) {
    for (const [currency, list] of grouped) {
      for (const a of list) {
        selectOptions.push({
          value: a.id,
          label: `${accountName(a)}${a.isArchived ? ` (${t("Archived")})` : ""}`,
          meta: a.currency,
          group: currency,
        });
      }
    }
  } else {
    for (const a of options) {
      selectOptions.push({
        value: a.id,
        label: `${accountName(a)}${a.isArchived ? ` (${t("Archived")})` : ""}`,
        meta: a.currency,
      });
    }
  }

  return (
    <label>
      {label}
      <Select
        required
        value={valueId}
        onChange={onChange}
        ariaLabel={label}
        options={selectOptions}
      />
    </label>
  );
}

type FormProps = Props & {
  action: EntryAction;
  asset?: ValuedAsset;
  initialEntry?: Entry;
  prefill?: EntryPrefill;
  sharedDraft?: SharedDraft;
  onDraftChange?: (next: SharedDraft) => void;
  allowAddAnother?: boolean;
};

function editFields(entry: Entry, action: EntryAction, accounts: Account[], baseCurrency: string) {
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
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error("Account not found");
    return account.currency;
  };
  const primaryCurrency = accountCurrency(primaryId);
  const otherCurrency = accountCurrency(otherId);
  const spentCurrency = "spentCurrency" in intent ? intent.spentCurrency : undefined;
  const currency = !primaryId ? baseCurrency : (spentCurrency ?? primaryCurrency!);
  return {
    primaryId,
    otherId,
    primaryCurrency,
    otherCurrency,
    spentCurrency,
    amount: decimalAmount(amountMinor, currency),
    entryDate: intent.entryDate,
    description: intent.description,
    tags: intent.tags,
    kind: intent.type === "OPENING" ? intent.kind : undefined,
    asset: "asset" in intent ? intent.asset : undefined,
    purchaseDate: intent.type === "OPENING" && intent.kind === "ASSET" ? intent.asset.purchaseDate : undefined,
    fxRate: "fxRate" in intent ? intent.fxRate : undefined,
    toFxRate: intent.type === "TRANSFER" ? intent.toFxRate : undefined,
    actual:
      "actualBaseAmountMinor" in intent && intent.actualBaseAmountMinor !== undefined
        ? decimalAmount(intent.actualBaseAmountMinor, baseCurrency)
        : undefined,
    excludeFromBudget:
      entry.excludeFromBudget || ("excludeFromBudget" in intent && Boolean(intent.excludeFromBudget)),
  };
}

export function EntryForm(props: FormProps) {
  const { baseCurrency } = useI18n();
  let saved;
  try {
    if (props.initialEntry) saved = editFields(props.initialEntry, props.action, props.accounts, baseCurrency);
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
  prefill,
  settings,
  saved,
  sharedDraft,
  onDraftChange,
  allowAddAnother = false,
}: FormProps & { saved?: ReturnType<typeof editFields> }) {
  const { t, accountName, baseCurrency } = useI18n();
  const baseStep = currencyStep(baseCurrency);
  const defaultForeignSpend = baseCurrency === "USD" ? "EUR" : "USD";
  const addAnotherRef = useRef(false);

  const primaryList = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.id === saved?.primaryId ||
          (action === "INVEST_REVALUE"
            ? !a.isArchived && a.subtype === "INVESTMENT"
            : action === "ASSET_BUY" || action === "ASSET_DISPOSE"
              ? payment(a)
              : funds(a)),
      ),
    [accounts, action, saved?.primaryId],
  );

  const [primaryId, setPrimaryId] = useState<string>(() => {
    if (saved?.primaryId) return saved.primaryId;
    if (initialAccount && funds(initialAccount)) return initialAccount.id;
    const lastId = localStorage.getItem("topaz.lastPaymentAccountId");
    const lastAcct = lastId ? accounts.find((a) => a.id === lastId && !a.isArchived) : undefined;
    if (lastAcct && (action === "INVEST_REVALUE" ? lastAcct.subtype === "INVESTMENT" : payment(lastAcct))) {
      return lastAcct.id;
    }
    return settings?.defaultPaymentAccountId || localStorage.getItem("topaz.defaultPaymentAccountId") || "cash";
  });

  // Sync primaryId only when switching into an action where the previous primary is ineligible (e.g. INVESTMENT).
  useEffect(() => {
    if (saved?.primaryId) return;
    if (primaryList.some((a) => a.id === primaryId)) return;
    setPrimaryId(primaryList[0]?.id ?? "");
  }, [action, primaryList, primaryId, saved?.primaryId]);

  const primary = primaryList.find((a) => a.id === primaryId);
  const [kind, setKind] = useState<string>(saved?.kind ?? "ACCOUNT");
  const historical = action === "OPENING" && kind === "ASSET";
  const assetTerms = historical || action === "ASSET_BUY";
  const [deprMethod, setDeprMethod] = useState<"STRAIGHT_LINE" | "SYD" | "MARKET_VALUED">(() => {
    const savedMethod = saved?.asset?.deprMethod;
    if (savedMethod === "STRAIGHT_LINE" || savedMethod === "SYD" || savedMethod === "MARKET_VALUED") {
      return savedMethod;
    }
    const pref = settings?.defaultDepreciationMethod ?? localStorage.getItem("topaz.defaultDepreciationMethod");
    return pref === "SYD" ? "SYD" : "STRAIGHT_LINE";
  });

  const [foreignEnabled, setForeignEnabled] = useState<boolean>(
    Boolean(saved?.spentCurrency && saved.spentCurrency !== baseCurrency),
  );
  const [spendCurrency, setSpendCurrency] = useState<string>(saved?.spentCurrency ?? defaultForeignSpend);
  const canChooseSpend = (action === "EXPENSE" || action === "ASSET_BUY") && primary?.currency === baseCurrency;
  const foreignSpend = canChooseSpend && foreignEnabled && spendCurrency !== baseCurrency;

  const [localAmount, setLocalAmount] = useState(
    saved?.amount ?? (prefill?.amountMinor ? decimalAmount(prefill.amountMinor, baseCurrency) : ""),
  );
  const [localDay, setLocalDay] = useState(saved?.entryDate ?? prefill?.entryDate ?? today());
  const [localDescription, setLocalDescription] = useState(saved?.description ?? prefill?.description ?? "");
  const [excludeFromBudget, setExcludeFromBudget] = useState<boolean>(
    Boolean(saved?.excludeFromBudget ?? prefill?.excludeFromBudget),
  );
  const [reimbursable, setReimbursable] = useState(false);
  const [localCreatedCats, setLocalCreatedCats] = useState<Account[]>([]);
  const [addingCat, setAddingCat] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatParentId, setNewCatParentId] = useState("");
  const [addingCatBusy, setAddingCatBusy] = useState(false);
  const [expandedParentId, setExpandedParentId] = useState<string | null>(null);

  const mergedAccounts = useMemo(() => {
    if (localCreatedCats.length === 0) return accounts;
    const ids = new Set(accounts.map((a) => a.id));
    return [...accounts, ...localCreatedCats.filter((c) => !ids.has(c.id))];
  }, [accounts, localCreatedCats]);

  const enteredAmount = sharedDraft ? sharedDraft.amount : localAmount;
  const day = sharedDraft ? sharedDraft.date : localDay;
  const description = sharedDraft ? sharedDraft.description : localDescription;

  const setEnteredAmount = (val: string) => {
    if (sharedDraft && onDraftChange) onDraftChange({ ...sharedDraft, amount: val });
    else setLocalAmount(val);
  };
  const setDay = (val: string) => {
    if (sharedDraft && onDraftChange) onDraftChange({ ...sharedDraft, date: val });
    else setLocalDay(val);
  };
  const setDescription = (val: string) => {
    if (sharedDraft && onDraftChange) onDraftChange({ ...sharedDraft, description: val });
    else setLocalDescription(val);
  };

  const secondaryList = useMemo(
    () =>
      mergedAccounts.filter(
        (a) =>
          (!a.isArchived || a.id === saved?.otherId) &&
          (action === "TRANSFER"
            ? (funds(a) || a.id === saved?.otherId) && a.id !== primary?.id
            : action === "EXPENSE"
              ? a.subtype === "OPERATING_EXPENSE" && (!foreignSpend || a.currency === baseCurrency)
              : a.subtype === "OPERATING_INCOME"),
      ),
    [mergedAccounts, action, primary?.id, foreignSpend, saved?.otherId, baseCurrency],
  );

  const hasOther = ["INCOME", "EXPENSE", "TRANSFER"].includes(action);
  const useCategoryChips = action === "EXPENSE" || action === "INCOME";

  const categoryTree = useMemo(() => {
    if (!useCategoryChips) {
      return {
        roots: [] as { account: Account; children: Account[] }[],
        leaves: [] as Account[],
        parentOf: new Map<string, Account>(),
      };
    }
    const byId = new Map(secondaryList.map((a) => [a.id, a]));
    const childrenByParent = new Map<string, Account[]>();
    for (const a of secondaryList) {
      if (a.parentId && byId.has(a.parentId)) {
        const list = childrenByParent.get(a.parentId);
        if (list) list.push(a);
        else childrenByParent.set(a.parentId, [a]);
      }
    }
    const roots = secondaryList
      .filter((a) => !a.parentId || !byId.has(a.parentId))
      .map((account) => ({
        account,
        children: childrenByParent.get(account.id) ?? [],
      }));
    const parentOf = new Map<string, Account>();
    for (const r of roots) {
      for (const c of r.children) parentOf.set(c.id, r.account);
    }
    const leaves = roots.flatMap((r) => (r.children.length > 0 ? r.children : [r.account]));
    return { roots, leaves, parentOf };
  }, [useCategoryChips, secondaryList]);

  const selectableOtherList = useCategoryChips ? categoryTree.leaves : secondaryList;

  const [otherId, setOtherId] = useState<string>(() => {
    if (saved?.otherId) return saved.otherId;
    if (initialAccount && !funds(initialAccount)) return initialAccount.id;
    if (action === "EXPENSE") {
      return localStorage.getItem("topaz.lastExpenseCategoryId") || "";
    }
    return "";
  });

  // Track previous action so we only auto-select a sensible default on action switch, never silently swap when foreignSpend filters out an existing choice.
  const prevActionRef = useRef<EntryAction>(action);
  useEffect(() => {
    const actionChanged = prevActionRef.current !== action;
    prevActionRef.current = action;
    if (actionChanged) {
      setExpandedParentId(null);
      if (!saved?.spentCurrency) {
        setForeignEnabled(false);
      }
      if (!saved?.excludeFromBudget) {
        setExcludeFromBudget(false);
      }
      setReimbursable(false);
      setAddingCat(false);
    }
    if (!hasOther || saved?.otherId) return;
    if (actionChanged) {
      if (action === "EXPENSE") {
        const last = localStorage.getItem("topaz.lastExpenseCategoryId");
        const hit = selectableOtherList.find((a) => a.id === last);
        setOtherId(hit?.id ?? selectableOtherList[0]?.id ?? "");
      } else {
        setOtherId(selectableOtherList[0]?.id ?? "");
      }
      return;
    }
    // If initial mount with empty otherId (or stale parent id), default to first eligible leaf option.
    if ((!otherId || (useCategoryChips && !selectableOtherList.some((a) => a.id === otherId))) && selectableOtherList.length > 0) {
      setOtherId(selectableOtherList[0].id);
      return;
    }
    // If the currently chosen option became ineligible (e.g. transfer target equals source or foreignSpend excluded non-CNY category), clear it so user explicitly re-picks.
    if (otherId && !secondaryList.some((a) => a.id === otherId)) {
      setOtherId("");
    }
  }, [action, hasOther, useCategoryChips, secondaryList, selectableOtherList, otherId, saved?.otherId]);

  const other = hasOther ? secondaryList.find((a) => a.id === otherId) : undefined;
  const archivedOtherFallback =
    hasOther && saved?.otherId && !other ? accounts.find((a) => a.id === saved.otherId) : undefined;
  const archivedPrimaryFallback =
    !historical && saved?.primaryId && !primary ? accounts.find((a) => a.id === saved.primaryId) : undefined;

  const [rates, setRates] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    if (saved?.primaryCurrency && saved.fxRate !== undefined) initial[saved.primaryCurrency] = String(saved.fxRate);
    if (saved?.otherCurrency && saved.toFxRate !== undefined) initial[saved.otherCurrency] = String(saved.toFxRate);
    return initial;
  });

  const [currencyWarning, setCurrencyWarning] = useState<string>("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const denomination = historical ? baseCurrency : foreignSpend ? spendCurrency : (primary?.currency ?? baseCurrency);
  const prevDenomRef = useRef<string>(denomination);

  useEffect(() => {
    if (prevDenomRef.current !== denomination) {
      if (enteredAmount.trim()) {
        setCurrencyWarning(denomination);
      } else {
        setCurrencyWarning("");
      }
      prevDenomRef.current = denomination;
    }
  }, [denomination, enteredAmount]);

  function handlePrimaryChange(nextId: string) {
    const nextAcct = primaryList.find((a) => a.id === nextId);
    setPrimaryId(nextId);
    // Reset foreign spend whenever leaving a base-currency account so hidden spendCurrency never resurrects later.
    if (!nextAcct || nextAcct.currency !== baseCurrency) {
      setForeignEnabled(false);
      setSpendCurrency(defaultForeignSpend);
    }
  }

  const source = !historical && primary?.currency && primary.currency !== baseCurrency ? primary.currency : undefined;
  const destination =
    action === "TRANSFER" && other?.currency && other.currency !== primary?.currency && other.currency !== baseCurrency
      ? other.currency
      : undefined;
  const manualFields = [source, destination].filter((c): c is string => c !== undefined);
  const invalidRate = manualFields.some((currency) => {
    const value = Number(rates[currency]);
    return rates[currency] && (!Number.isFinite(value) || value <= 0);
  });

  const currencies = new Set<string>();
  if (!historical) {
    for (const currency of manualFields) {
      if (!rates[currency]) currencies.add(currency);
    }
    if (action !== "TRANSFER" && other && other.currency !== primary?.currency && other.currency !== baseCurrency) {
      currencies.add(other.currency);
    }
  }
  if (foreignSpend && !saved?.actual) currencies.add(spendCurrency);

  const currencyList = [...currencies].sort();
  const fxKey = day && currencyList.length > 0 ? `${day}/${currencyList.join(",")}` : "";
  const fx = useLoad(
    fxKey,
    () =>
      Promise.all(
        currencyList.map((currency) =>
          api<{ currency: string; rate: number; source: "base" | "cache" | "live" }>(
            "fx/rate?" + new URLSearchParams({ currency, date: day }),
          ),
        ),
      ),
    { keepPrevious: false, enabled: Boolean(fxKey) },
  );

  const fxReady =
    currencyList.length === 0 ||
    (!fx.loading &&
      !fx.error &&
      Boolean(fx.data) &&
      currencyList.every((code) => fx.data!.some((q) => q.currency === code)));

  const hasArchivedSelection = Boolean(primary?.isArchived || other?.isArchived);
  const title = initialEntry ? "Save changes" : action === "ASSET_DISPOSE" ? "Record sale" : "Save entry";

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const keepOpen = addAnotherRef.current;
    addAnotherRef.current = false;
    const data = new FormData(e.currentTarget);
    const field = (name: string) => String(data.get(name));
    setError("");
    setBusy(true);
    try {
      if (hasArchivedSelection) {
        throw new Error("Archived account cannot be reposted; pick an active account.");
      }
      if (!denomination || (!historical && !primary)) {
        throw new Error("Choose the accounts for this entry.");
      }
      if (hasOther && !(action === "EXPENSE" && reimbursable && !initialEntry) && !other) {
        throw new Error(action === "TRANSFER" ? "Choose the accounts for this entry." : "Choose a category for this entry.");
      }
      const amount = minorUnits(enteredAmount.trim(), denomination);
      if (action === "OPENING" && !historical && amount === 0) throw new Error("Opening balance must be nonzero.");
      if (["EXPENSE", "INCOME", "TRANSFER", "ASSET_BUY"].includes(action) && amount <= 0) {
        throw new Error("Amount must be greater than 0");
      }
      if ((action === "INVEST_REVALUE" || action === "ASSET_DISPOSE") && amount < 0) {
        throw new Error("Amount cannot be negative");
      }
      const desc =
        description.trim() ||
        asset?.name ||
        data.get("name")?.toString().trim() ||
        (action !== "ASSET_DISPOSE" && t(tabs[action]));
      if (!desc) throw new Error("Enter a description.");
      const meta = { entryDate: day, description: desc, tags: saved?.tags };
      const fxRate = data.get("fxRate") ? Number(field("fxRate")) : undefined;
      const toFxRate = data.get("toFxRate") ? Number(field("toFxRate")) : undefined;
      const terms = () => ({
        name: field("name").trim(),
        usefulLifeMonths: deprMethod === "MARKET_VALUED" ? 1 : Number(field("life")),
        salvageValueMinor: deprMethod === "MARKET_VALUED" ? 0 : minorUnits(field("salvage"), baseCurrency),
        deprMethod,
      });
      const spend = foreignSpend
        ? {
            spentAmountMinor: amount,
            spentCurrency: spendCurrency,
            actualBaseAmountMinor: data.has("actual") ? minorUnits(field("actual"), baseCurrency) : undefined,
          }
        : { amountMinor: amount, fxRate };

      let intent: Intent;
      switch (action) {
        case "EXPENSE":
          if (reimbursable && !initialEntry) {
            if (foreignSpend) {
              throw new Error(t("Reimbursable advances require booking in the account's native currency."));
            }
            let receivable = mergedAccounts.find(
              (a) => !a.isArchived && a.subtype === "RECEIVABLE" && a.currency === primary!.currency,
            ) ?? mergedAccounts.find((a) => !a.isArchived && a.subtype === "RECEIVABLE");
            if (!receivable) {
              receivable = await api<Account>("accounts", {
                name: t("Reimbursements"),
                subtype: "RECEIVABLE",
                currency: primary!.currency,
              });
            }
            intent = {
              ...meta,
              type: "TRANSFER",
              fromAccountId: primary!.id,
              toAccountId: receivable.id,
              amountMinor: amount,
              fxRate,
            };
          } else {
            intent = {
              ...meta,
              type: action,
              paymentAccountId: primary!.id,
              expenseAccountId: other!.id,
              ...(excludeFromBudget && { excludeFromBudget: true }),
              ...spend,
            };
          }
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
            fxRate,
            toFxRate,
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
        case "ASSET_DISPOSE": {
          const disposed = await api<{ entryId: string }>("assets/" + asset!.id + "/dispose", {
            ...meta,
            receiptAccountId: primary!.id,
            proceedsMinor: amount,
            fxRate,
          });
          done("Asset sale recorded.", {
            action,
            entryDate: day,
            primaryId: primary?.id,
            entryId: disposed.entryId,
            proceedsMinor: amount,
          });
          return;
        }
      }

      if (initialEntry) {
        const updated = await api<{ entryId?: string; assetId?: string }>("entries/" + initialEntry.id, {
          method: "PUT",
          body: intent,
        });
        done("Entry updated.", {
          action,
          entryDate: day,
          primaryId: primary?.id,
          entryId: updated?.entryId ?? initialEntry.id,
          assetId: updated?.assetId,
        });
      } else {
        const created = await api<{ entryId: string; assetId?: string }>("intents", intent);
        if (primary && payment(primary) && ["EXPENSE", "INCOME", "TRANSFER", "ASSET_BUY"].includes(action)) {
          localStorage.setItem("topaz.lastPaymentAccountId", primary.id);
        }
        if (action === "EXPENSE" && other) {
          localStorage.setItem("topaz.lastExpenseCategoryId", other.id);
        }
        setCurrencyWarning("");
        if (keepOpen) {
          setExcludeFromBudget(false);
          setReimbursable(false);
        }
        done("Entry saved.", {
          action,
          entryDate: day,
          primaryId: primary?.id,
          entryId: created?.entryId,
          assetId: created?.assetId,
          keepOpen,
        });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  let preview: string | undefined;
  const quote = fx.data?.find((q) => q.currency === spendCurrency);
  if (foreignSpend && quote && enteredAmount && primary) {
    try {
      const estBaseMinor = convert(
        minorUnits(enteredAmount, spendCurrency),
        spendCurrency,
        quote.rate,
        true,
        primary.fxMarkupBps,
        baseCurrency,
      );
      preview = t("Estimated {value}", `${decimalAmount(estBaseMinor, baseCurrency)} ${baseCurrency}`);
    } catch (err) {
      preview = (err as Error).message;
    }
  }

  const allowNegative = action === "OPENING" && !historical;
  const budgetMinor = settings?.monthlyBudgetMinor ?? Number(localStorage.getItem("topaz.monthlyBudgetMinor") ?? 0);
  const showOneOffNudge = useMemo(() => {
    if (action !== "EXPENSE" || excludeFromBudget || !enteredAmount || !denomination || budgetMinor <= 0) {
      return false;
    }
    try {
      const rawMinor = minorUnits(enteredAmount, denomination);
      if (rawMinor <= 0) return false;
      let baseMinor = rawMinor;
      if (denomination !== baseCurrency) {
        const r = Number(rates[denomination]) || fx.data?.find((q) => q.currency === denomination)?.rate;
        if (!r || !Number.isFinite(r) || r <= 0) return false;
        baseMinor = convert(rawMinor, denomination, r, true, 0, baseCurrency);
      }
      return baseMinor >= budgetMinor * 0.5;
    } catch {
      return false;
    }
  }, [action, excludeFromBudget, enteredAmount, denomination, budgetMinor, rates, fx.data, baseCurrency]);

  const expandedRoot = categoryTree.roots.find((r) => r.account.id === expandedParentId && r.children.length > 0);
  const selectedParent = other ? categoryTree.parentOf.get(other.id) : undefined;

  return (
    <Form className="entry-form" onSubmit={submit}>
      {action === "OPENING" && (
        <label>
          {t("Starting balance for")}
          <Select
            value={kind}
            onChange={setKind}
            ariaLabel={t("Starting balance for")}
            options={[
              { value: "ACCOUNT", label: t("An account") },
              { value: "ASSET", label: t("An existing asset") },
            ]}
          />
        </label>
      )}

      {/* Hero amount input first */}
      <div className="amount-hero">
        <div className="amount-hero-head">
          <label htmlFor="topaz-amount-input">
            {t(
              action === "INVEST_REVALUE"
                ? "Current market value"
                : historical
                  ? "Purchase price"
                  : action === "ASSET_DISPOSE"
                    ? "Sale proceeds"
                    : "Amount",
            )}
          </label>
          <span className="amount-ccy-code">{denomination}</span>
        </div>
        <div className="amount-hero-input-row">
          {allowNegative && (
            <button
              type="button"
              className="sign-toggle-btn"
              aria-label={t("Toggle sign")}
              onClick={() => {
                if (!enteredAmount) setEnteredAmount("-");
                else if (enteredAmount.startsWith("-")) setEnteredAmount(enteredAmount.slice(1));
                else setEnteredAmount("-" + enteredAmount);
              }}
            >
              +/−
            </button>
          )}
          <input
            id="topaz-amount-input"
            className="amount-hero-input"
            name="amount"
            value={enteredAmount}
            onChange={(e) => {
              setEnteredAmount(e.target.value);
              if (currencyWarning) setCurrencyWarning("");
            }}
            onWheel={(e) => e.currentTarget.blur()}
            type="number"
            inputMode="decimal"
            step={denomination ? 10 ** -fraction(denomination) : "any"}
            min={allowNegative ? undefined : 0}
            placeholder="0.00"
            required
          />
        </div>
        {currencyWarning && (
          <p className="currency-change-hint" role="status">
            {t("Currency changed to {value}. Please verify the amount.", currencyWarning)}
          </p>
        )}
        {allowNegative && (primary?.subtype === "CREDIT" || primary?.subtype === "LOAN") && (
          <p className="field-hint">
            {t("Credit cards & loans: enter a positive opening balance for existing debt.")}
          </p>
        )}
      </div>

      {/* Collapsible Parent -> Child category picker for Expense / Income */}
      {useCategoryChips && !(action === "EXPENSE" && reimbursable && !initialEntry) && (
        <fieldset className="category-chips-fieldset">
          <legend>
            {t("Category")}
            {other && selectedParent && (
              <span className="cat-selected-crumb">
                {accountName(selectedParent)} / <b>{accountName(other)}</b>
              </span>
            )}
          </legend>
          {categoryTree.roots.length === 0 ? (
            <p className="field-hint">{t("No eligible categories")}</p>
          ) : (
            <>
              <div className="category-chips">
                {categoryTree.roots.map(({ account: root, children }) => {
                  const hasChildren = children.length > 0;
                  const activeChild = hasChildren ? children.find((c) => c.id === otherId) : undefined;
                  const isSelected = root.id === otherId || Boolean(activeChild);
                  const isExpanded = expandedParentId === root.id;
                  if (!hasChildren) {
                    return (
                      <label
                        key={root.id}
                        className={isSelected ? "cat-chip is-selected" : "cat-chip"}
                      >
                        <input
                          className="sr-only"
                          type="radio"
                          name="category-chip"
                          value={root.id}
                          checked={otherId === root.id}
                          onChange={() => {
                            setOtherId(root.id);
                            setExpandedParentId(null);
                          }}
                        />
                        <span>
                          {accountName(root)}
                          {root.currency !== baseCurrency ? ` · ${root.currency}` : ""}
                          {root.isArchived ? ` (${t("Archived")})` : ""}
                        </span>
                      </label>
                    );
                  }
                  return (
                    <button
                      key={root.id}
                      type="button"
                      className={
                        isSelected
                          ? "cat-chip cat-parent-chip is-selected"
                          : isExpanded
                            ? "cat-chip cat-parent-chip is-expanded"
                            : "cat-chip cat-parent-chip"
                      }
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedParentId(isExpanded ? null : root.id)}
                    >
                      <span>
                        {accountName(root)}
                        {activeChild && (
                          <em className="cat-parent-sub"> · {accountName(activeChild)}</em>
                        )}
                      </span>
                      {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="cat-chip cat-add-chip"
                  onClick={() => {
                    setAddingCat((v) => !v);
                    setNewCatParentId(expandedParentId ?? "");
                    setNewCatName("");
                  }}
                >
                  <Plus size={13} />
                  <span>{t("New category")}</span>
                </button>
              </div>
              {addingCat && (
                <div className="inline-cat-creator">
                  <input
                    type="text"
                    value={newCatName}
                    placeholder={t("Category name")}
                    onChange={(e) => setNewCatName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const trimmed = newCatName.trim();
                        if (!trimmed || addingCatBusy) return;
                        setAddingCatBusy(true);
                        api<Account>("accounts", {
                          name: trimmed,
                          subtype: action === "INCOME" ? "OPERATING_INCOME" : "OPERATING_EXPENSE",
                          currency: baseCurrency,
                          ...(newCatParentId ? { parentId: newCatParentId } : {}),
                        })
                          .then((created) => {
                            const nextAcct: Account = {
                              ...created,
                              origBalanceMinor: 0,
                              baseBalanceMinor: 0,
                            };
                            setLocalCreatedCats((prev) => [...prev, nextAcct]);
                            setOtherId(created.id);
                            setAddingCat(false);
                            setNewCatName("");
                            setExpandedParentId(null);
                          })
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                          .finally(() => setAddingCatBusy(false));
                      }
                    }}
                  />
                  <select
                    className="csv-inline-select"
                    value={newCatParentId}
                    onChange={(e) => setNewCatParentId(e.target.value)}
                    aria-label={t("Parent category (optional)")}
                  >
                    <option value="">{t("Top-level category")}</option>
                    {categoryTree.roots.map(({ account: r }) => (
                      <option key={r.id} value={r.id}>
                        {accountName(r)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="secondary"
                    disabled={addingCatBusy || !newCatName.trim()}
                    onClick={async () => {
                      const trimmed = newCatName.trim();
                      if (!trimmed) return;
                      setAddingCatBusy(true);
                      setError("");
                      try {
                        const created = await api<Account>("accounts", {
                          name: trimmed,
                          subtype: action === "INCOME" ? "OPERATING_INCOME" : "OPERATING_EXPENSE",
                          currency: baseCurrency,
                          ...(newCatParentId ? { parentId: newCatParentId } : {}),
                        });
                        const nextAcct: Account = {
                          ...created,
                          origBalanceMinor: 0,
                          baseBalanceMinor: 0,
                        };
                        setLocalCreatedCats((prev) => [...prev, nextAcct]);
                        setOtherId(created.id);
                        setAddingCat(false);
                        setNewCatName("");
                        setExpandedParentId(null);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setAddingCatBusy(false);
                      }
                    }}
                  >
                    {addingCatBusy ? t("Saving…") : t("Add")}
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => setAddingCat(false)}
                  >
                    {t("Cancel")}
                  </button>
                </div>
              )}
              {expandedRoot && (
                <div
                  className="cat-child-tray"
                  role="region"
                  aria-label={t("Choose a subcategory under {value}", accountName(expandedRoot.account))}
                >
                  <div className="cat-child-tray-head">
                    <span>{accountName(expandedRoot.account)}</span>
                  </div>
                  <div className="category-chips">
                    {expandedRoot.children.map((child) => (
                      <label
                        key={child.id}
                        className={otherId === child.id ? "cat-chip cat-child-chip is-selected" : "cat-chip cat-child-chip"}
                      >
                        <input
                          className="sr-only"
                          type="radio"
                          name="category-chip"
                          value={child.id}
                          checked={otherId === child.id}
                          onChange={() => {
                            setOtherId(child.id);
                            setExpandedParentId(null);
                          }}
                        />
                        <span>
                          {accountName(child)}
                          {child.currency !== baseCurrency ? ` · ${child.currency}` : ""}
                          {child.isArchived ? ` (${t("Archived")})` : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          {archivedOtherFallback && (
            <p className="currency-change-hint">
              {accountName(archivedOtherFallback)} ({t("Archived")}) —{" "}
              {t("Archived account cannot be reposted; pick an active account.")}
            </p>
          )}
        </fieldset>
      )}

      {assetTerms && (
        <label>
          {t("Asset name")}
          <input
            name="name"
            defaultValue={saved?.asset?.name ?? prefill?.assetName}
            required
            pattern=".*\S.*"
            placeholder={t("e.g. Laptop")}
          />
        </label>
      )}

      <div className="form-grid">
        {!historical && (
          <AccountSelect
            label={t(
              action === "INCOME" || action === "ASSET_DISPOSE"
                ? "Received into"
                : action === "TRANSFER"
                  ? "From"
                  : ["EXPENSE", "ASSET_BUY"].includes(action)
                    ? "Paid from"
                    : "Account",
            )}
            options={primaryList}
            valueId={primary?.id ?? ""}
            onChange={handlePrimaryChange}
            archivedFallback={archivedPrimaryFallback}
          />
        )}
        {action === "TRANSFER" && (
          <AccountSelect
            label={t("Move to")}
            options={secondaryList}
            valueId={other?.id ?? ""}
            onChange={setOtherId}
            archivedFallback={archivedOtherFallback}
          />
        )}
        <label>
          {t(historical ? "Opening date" : "Date")}
          <input type="date" value={day} required onChange={(e) => setDay(e.target.value)} />
        </label>
      </div>

      {/* One-off / extraordinary expense toggle (excludes from daily budget bar while keeping full cashflow real) */}
      {action === "EXPENSE" && (
        <div className="oneoff-toggle-wrap">
          {!reimbursable && (
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={excludeFromBudget}
                onChange={(e) => setExcludeFromBudget(e.target.checked)}
              />
              <span>{t("Exclude from daily budget (one-off / extraordinary)")}</span>
            </label>
          )}
          {!initialEntry && !foreignSpend && (
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={reimbursable}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setReimbursable(checked);
                  if (checked) setExcludeFromBudget(false);
                }}
              />
              <span>{t("Mark as reimbursable advance (books to Receivable, won't affect budget)")}</span>
            </label>
          )}
          {!reimbursable && showOneOffNudge && (
            <div className="oneoff-nudge" role="status">
              <span>{t("Large amount (≥50% of monthly budget) — mark as one-off?")}</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => setExcludeFromBudget(true)}
              >
                {t("Mark as one-off")}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Foreign-currency spend toggle only when paying from a base-currency account */}
      {canChooseSpend && (
        <div className="foreign-spend-box">
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={foreignEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                setForeignEnabled(next);
                if (next && spendCurrency === baseCurrency) setSpendCurrency(defaultForeignSpend);
              }}
            />
            <span>{t("Foreign currency spend")}</span>
          </label>
          {foreignEnabled && (
            <label className="foreign-ccy-select">
              {t("Spend currency")}
              <Select
                value={spendCurrency}
                onChange={setSpendCurrency}
                ariaLabel={t("Spend currency")}
                options={[...new Set([...spendCurrencies, spendCurrency])]
                  .filter((code) => code !== baseCurrency)
                  .map((code) => ({ value: code, label: code }))}
              />
            </label>
          )}
        </div>
      )}

      {/* Preserve settled base-currency statement amount field when editing a settled foreign spend */}
      {foreignSpend && saved?.actual !== undefined && (
        <label>
          {t("Bank statement amount ({value})", baseCurrency)}
          <input
            name="actual"
            type="number"
            inputMode="decimal"
            onWheel={(e) => e.currentTarget.blur()}
            min={baseStep}
            step={baseStep}
            required
            defaultValue={saved.actual}
          />
        </label>
      )}

      <label>
        {t("Description")} <span className="muted">{t("(optional)")}</span>
        <input
          name="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t(action === "EXPENSE" ? "e.g. Weekly groceries" : "Add a note")}
        />
      </label>

      {manualFields.length > 0 && (
        <div className="form-grid">
          {manualFields.map((currency) => (
            <label key={currency}>
              {t(
                currency === source
                  ? "Exchange rate ({value})"
                  : "Destination rate ({value})",
                `${currency} → ${baseCurrency}`,
              )}
              <input
                name={currency === source ? "fxRate" : "toFxRate"}
                type="number"
                inputMode="decimal"
                onWheel={(e) => e.currentTarget.blur()}
                min="0"
                step="any"
                value={rates[currency] ?? ""}
                placeholder={t("Automatic")}
                onChange={(e) => setRates({ ...rates, [currency]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}

      {historical && (
        <label>
          {t("Original purchase date")}
          <input name="purchaseDate" type="date" defaultValue={saved?.purchaseDate} max={day} required />
        </label>
      )}

      {assetTerms && (
        <>
          <label>
            {t("Valuation & depreciation")}
            <Select
              name="method"
              ariaLabel={t("Valuation & depreciation")}
              value={deprMethod}
              onChange={(val) => setDeprMethod(val as "STRAIGHT_LINE" | "SYD" | "MARKET_VALUED")}
              options={[
                { value: "STRAIGHT_LINE", label: t("Evenly over time (Straight-line)") },
                { value: "SYD", label: t("More in the early months (SYD)") },
                { value: "MARKET_VALUED", label: t("Market valued · no depreciation (e.g. home, gold)") },
              ]}
            />
          </label>
          {deprMethod === "MARKET_VALUED" ? (
            <p className="field-hint">
              {t("No monthly depreciation. Calibrate current market value anytime without affecting cashflow or daily budget.")}
            </p>
          ) : (
            <div className="form-grid">
              <label>
                {t("Expected use (months)")}
                <input
                  name="life"
                  type="number"
                  inputMode="numeric"
                  onWheel={(e) => e.currentTarget.blur()}
                  defaultValue={saved?.asset?.usefulLifeMonths ?? prefill?.usefulLifeMonths}
                  min="1"
                  step="1"
                  required
                />
              </label>
              <label>
                {t("Expected resale value ({value})", baseCurrency)}
                <input
                  name="salvage"
                  type="number"
                  inputMode="decimal"
                  onWheel={(e) => e.currentTarget.blur()}
                  min="0"
                  step={baseStep}
                  required
                  defaultValue={
                    saved?.asset
                      ? decimalAmount(saved.asset.salvageValueMinor, baseCurrency)
                      : prefill?.salvageValueMinor !== undefined
                        ? decimalAmount(prefill.salvageValueMinor, baseCurrency)
                        : "0"
                  }
                />
              </label>
            </div>
          )}
        </>
      )}

      {currencyList.length > 0 &&
        (fx.error ? (
          <Alert>{fx.error}</Alert>
        ) : (
          <div className="fx">
            <Repeat2 size={16} />
            {fxReady && fx.data
              ? fx.data.map((q) => (
                  <span key={q.currency}>
                    1 {q.currency} = {Number(q.rate).toFixed(4)} {baseCurrency} · {t(q.source)}
                  </span>
                ))
              : t("Looking up exchange rate…")}
          </div>
        ))}

      {preview && primary && (
        <strong className="estimate" role="status">
          {preview} · {t("{value}% markup", primary.fxMarkupBps / 100)}
        </strong>
      )}

      {currencyList.length > 0 && (
        <small>
          {t("Exchange rate sources")} · <a href="https://www.exchangerate-api.com">ExchangeRate-API</a> ·{" "}
          <a href="https://frankfurter.dev">Frankfurter</a>
        </small>
      )}

      {hasArchivedSelection && (
        <Alert>{t("Archived account cannot be reposted; pick an active account.")}</Alert>
      )}
      {error && <Alert>{error}</Alert>}

      <div className="form-footer">
        {allowAddAnother && !initialEntry && action !== "ASSET_DISPOSE" && (
          <button
            type="submit"
            className="secondary add-another-btn"
            disabled={busy || invalidRate || !fxReady || hasArchivedSelection}
            onClick={() => {
              addAnotherRef.current = true;
            }}
          >
            <PlusCircle size={16} />
            {t("Save & add another")}
          </button>
        )}
        <button
          type="submit"
          className="primary submit-entry-btn"
          disabled={busy || invalidRate || !fxReady || hasArchivedSelection}
          onClick={() => {
            addAnotherRef.current = false;
          }}
        >
          {t(busy ? "Saving…" : title)}
          <ArrowRight size={17} />
        </button>
      </div>
    </Form>
  );
}
