import { NetWorth } from "./statistics";
import { Assets } from "./assets";
import { AddAccount } from "./add-account";
import { useState, useSyncExternalStore, type ComponentProps } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  BookOpen,
  Box,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronRight,
  Coins,
  CreditCard,
  Landmark,
  Plus,
  Receipt,
  Scale,
  SlidersHorizontal,
} from "lucide-react";
import {
  api,
  walletGroups,
  fraction,
  minorUnits,
  funds,
  names,
  useLoad,
  type Account,
  type AccountEntry,
  type Bootstrap,
} from "./data";
import { useI18n, type Notice, type Label } from "./i18n";
import { EntryDescription, PostingTable, SettlementRow } from "./ledger";
import { Alert, Form, Modal } from "./ui";

const groups = {
  Cash: Banknote,
  Checking: Landmark,
  Saving: Coins,
  "Credit cards": CreditCard,
  Receivable: Receipt,
  Investment: ChartNoAxesColumnIncreasing,
  "Fixed assets": Box,
  Income: ArrowUpRight,
  Expenses: Receipt,
  "System accounts": Scale,
} satisfies Partial<Record<Label, typeof Banknote>>;
type Group = keyof typeof groups;
const roles: Record<Account["subtype"], Group> = {
  CASH: "Cash",
  CHECKING: "Checking",
  SAVING: "Saving",
  CREDIT: "Credit cards",
  RECEIVABLE: "Receivable",
  INVESTMENT: "Investment",
  FIXED_ORIG: "Fixed assets",
  FIXED_DEPR: "Fixed assets",
  OPERATING_INCOME: "Income",
  OPERATING_EXPENSE: "Expenses",
  DEPRECIATION_EXP: "System accounts",
  OPENING_EQUITY: "System accounts",
  DISPOSAL_PNL: "System accounts",
  UNREALIZED_PNL: "System accounts",
};
const financial: Group[] = ["Cash", "Checking", "Saving", "Credit cards", "Receivable", "Investment"];
const templates = {
  SINGLE: "Single currency",
  GLOBAL_CNY: "Global CNY card",
  MULTI_POCKET: "Multi-currency wallet",
};
const categoryUrl = (group: Group) =>
  group === "Fixed assets" ? "/accounts?tab=assets" : "/accounts?" + new URLSearchParams({ group });
const entryUrlFor = (account: Account) => "/entry?" + new URLSearchParams({ accountId: account.id });
export const accountLedgerUrl = (id: string) => "/accounts?" + new URLSearchParams({ accountId: id });
export const canAddEntry = (a: Account) =>
  funds(a) || (!a.isArchived && ["OPERATING_INCOME", "OPERATING_EXPENSE"].includes(a.subtype));

function Amount({
  minor,
  currency,
  signed = false,
}: {
  minor: number | bigint;
  currency: string;
  signed?: boolean;
}) {
  const { locale } = useI18n();
  const digits = fraction(currency);
  const units = BigInt(minor);
  const magnitude = units < 0n ? -units : units;
  const scale = 10n ** BigInt(digits);
  const whole = (magnitude / scale).toLocaleString(locale);
  const decimal = digits ? "." + String(magnitude % scale).padStart(digits, "0") : "";
  const sign = units < 0n ? "-" : signed && units > 0n ? "+" : "";
  return (
    <>
      {sign}
      {currency === "CNY" && "¥"}
      {whole}
      {decimal}
      {currency !== "CNY" && " " + currency}
    </>
  );
}

type Props = { accounts: Account[]; go: (url: string) => void };
function AccountLink({ href, go, ...props }: ComponentProps<"a"> & { href: string; go: Props["go"] }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
          event.preventDefault();
          go(href);
        }
      }}
    />
  );
}

const desktopQuery = window.matchMedia("(min-width: 1024px)");
function subscribeToWidth(callback: () => void) {
  desktopQuery.addEventListener("change", callback);
  return () => desktopQuery.removeEventListener("change", callback);
}
export function useDesktopAccounts() {
  return useSyncExternalStore(subscribeToWidth, () => desktopQuery.matches);
}

type WorkspaceProps = {
  data: Bootstrap;
  selected?: Account;
  desktop: boolean;
  assetsTab: boolean;
  requestedGroup: string | null;
  month: string;
  asOf: string;
  archived: boolean;
  setArchived: (show: boolean) => void;
  go: Props["go"];
  done: (msg: Notice) => void;
};

export function AccountsWorkspace({
  data,
  selected,
  desktop,
  assetsTab,
  requestedGroup,
  month,
  asOf,
  archived,
  setArchived,
  go,
  done,
}: WorkspaceProps) {
  const { t, date, money } = useI18n();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account>();
  const { accounts, balanceSheet: sheet } = data;
  if (!desktop && selected)
    return <AccountLedger account={selected} accounts={accounts} go={go} done={done} />;

  const showArchived = archived || Boolean(selected?.isArchived);
  const visible = accounts.filter((a) => showArchived || !a.isArchived);
  const byGroup = new Map<Group, Account[]>();
  for (const account of visible) {
    const group = roles[account.subtype];
    const rows = byGroup.get(group);
    if (rows) rows.push(account);
    else byGroup.set(group, [account]);
  }
  const mainGroups: Group[] = [...financial.filter((group) => byGroup.has(group)), "Fixed assets"];
  const category = selected
    ? roles[selected.subtype]
    : assetsTab
      ? "Fixed assets"
      : (mainGroups.find((group) => group === requestedGroup) ?? mainGroups[0]);
  const subtotal = (group: Group) =>
    group === "Fixed assets"
      ? BigInt(sheet.fixedNet)
      : byGroup.get(group)!.reduce((sum, account) => sum + BigInt(account.baseBalanceMinor), 0n);
  const buyAsset = () => go("/entry?type=asset");
  const assetsView = (
    <Assets
      month={month}
      asOf={asOf}
      assets={
        desktop && !showArchived
          ? data.assets.filter((a) => !a.disposedDate || a.disposedDate > asOf)
          : data.assets
      }
      accounts={accounts}
      done={done}
      add={buyAsset}
    />
  );
  const controls = (
    <div className="accounts-controls">
      <label className="archive-control">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => {
            setArchived(e.target.checked);
            if (!e.target.checked && selected?.isArchived) go(categoryUrl(category));
          }}
        />
        {t("Show archived")}
      </label>
      <button
        className={desktop ? "primary" : "secondary"}
        onClick={desktop && category === "Fixed assets" ? buyAsset : () => setAdding(true)}
      >
        <Plus size={15} />
        {t(desktop && category === "Fixed assets" ? "Add Asset" : "Add Card / Account")}
      </button>
    </div>
  );
  function categoryLink(group: Group) {
    const Icon = groups[group];
    return (
      <AccountLink
        go={go}
        href={categoryUrl(group)}
        className="category-link"
        key={group}
        aria-current={category === group ? "page" : undefined}
      >
        <Icon size={16} />
        <span>{t(group)}</span>
        <strong>
          <Amount minor={subtotal(group)} currency="CNY" />
        </strong>
      </AccountLink>
    );
  }
  return (
    <>
      {desktop ? (
        <div className="accounts-workspace">
          <section className="account-directory" aria-label={t("Account directory")}>
            <dl className="rail-totals" aria-label={t("Net worth as of {value}", date(asOf))}>
              {(
                [
                  ["Net Worth", sheet.netWorth],
                  ["Liquid", sheet.liquidNetWorth],
                  ["Invest", sheet.investmentNet],
                  ["Fixed", sheet.fixedNet],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt>{t(label)}</dt>
                  <dd>{money(value)}</dd>
                </div>
              ))}
            </dl>
            <nav className="category-nav" aria-label={t("Account categories")}>
              {mainGroups.map(categoryLink)}
            </nav>
          </section>
          <section className="category-pane" aria-label={t(category)}>
            <header className="category-header">
              <div>
                <h2>{t(category)}</h2>
                <p>
                  {t("Balance")}{" "}
                  <strong>
                    <Amount minor={subtotal(category)} currency="CNY" />
                  </strong>
                </p>
              </div>
              {controls}
            </header>
            {selected ? (
              <div className="ledger-pane">
                <AccountLedger
                  key={selected.id}
                  accounts={accounts}
                  account={selected}
                  go={go}
                  done={done}
                  backGroup={category}
                  onBack={() => {
                    if (selected.isArchived) setArchived(true);
                    go(categoryUrl(category));
                  }}
                />
              </div>
            ) : category === "Fixed assets" ? (
              assetsView
            ) : (
              <div className="account-card-list">
                {groupCategoryAccounts(byGroup.get(category)!, category).map((item) =>
                  item.accounts.length === 1 ? (
                    <AccountCard key={item.accounts[0].id} account={item.accounts[0]} go={go} onEdit={setEditing} />
                  ) : (
                    <BankGroupCard
                      key={item.key}
                      title={item.title}
                      category={category}
                      accounts={item.accounts}
                      go={go}
                      onEdit={setEditing}
                    />
                  ),
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
          <section className="net-worth">
            <NetWorth sheet={sheet} />
          </section>
          <div className="account-segments" role="group" aria-label={t("Accounts")}>
            <button aria-pressed={!assetsTab} onClick={() => go("/accounts")}>
              {t("Financial accounts")}
            </button>
            <button aria-pressed={assetsTab} onClick={() => go("/accounts?tab=assets")}>
              {t("Fixed assets")}
            </button>
          </div>
          {assetsTab ? (
            assetsView
          ) : (
            <>
              {controls}
              <section aria-label={t("Account directory")}>
                <div className="directory-title">
                  <h2>{t("Account balances")}</h2>
                  <span>{t("All dates")}</span>
                </div>
                <AccountList accounts={visible} go={go} />
              </section>
            </>
          )}
        </>
      )}
      {adding && (
        <AddAccount
          close={() => setAdding(false)}
          done={() => {
            setAdding(false);
            done("Account created.");
          }}
        />
      )}
      {editing && (
        <EditAccountModal
          account={editing}
          close={() => setEditing(undefined)}
          done={() => {
            setEditing(undefined);
            done("Account updated.");
          }}
        />
      )}
    </>
  );
}

const bankMergeCategories = new Set<Group>(["Checking", "Saving", "Credit cards"]);

function bankFamilyPrefix(name: string) {
  const tokens = name.trim().split(/\s+/);
  return tokens.length >= 2 ? tokens.slice(0, -1).join(" ") : "";
}

function groupCategoryAccounts(accounts: Account[], category: Group) {
  const counts = new Map<string, number>();
  if (bankMergeCategories.has(category)) {
    for (const account of accounts) {
      if (account.walletGroup) continue;
      const prefix = bankFamilyPrefix(account.name);
      if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  const buckets = new Map<string, { key: string; title: string; accounts: Account[] }>();
  for (const account of accounts) {
    const prefix = bankMergeCategories.has(category) ? bankFamilyPrefix(account.name) : "";
    const groupTitle = account.walletGroup || (prefix && (counts.get(prefix) ?? 0) >= 2 ? prefix : "");
    const key = groupTitle ? `group:${groupTitle}` : `single:${account.id}`;
    const existing = buckets.get(key);
    if (existing) existing.accounts.push(account);
    else buckets.set(key, { key, title: groupTitle || account.name, accounts: [account] });
  }
  return Array.from(buckets.values());
}

function BankGroupCard({
  title,
  category,
  accounts,
  go,
  onEdit,
}: {
  title: string;
  category: Group;
  accounts: Account[];
  go: Props["go"];
  onEdit: (account: Account) => void;
}) {
  const { t, accountName } = useI18n();
  const [activeId, setActiveId] = useState<string>("all");
  const Icon = groups[category];
  const activeAccount = accounts.find((a) => a.id === activeId);
  const currencies = [...new Set(accounts.map((a) => a.currency))].join(", ");
  const totalBase = accounts.reduce((sum, a) => sum + BigInt(a.baseBalanceMinor), 0n);
  const targetAccount = activeAccount ?? accounts[0];
  const entryUrl = entryUrlFor(targetAccount);

  return (
    <article className="panel account-card bank-group-card">
      <header className="account-card-heading">
        <span className="card-account-icon">
          <Icon size={21} />
        </span>
        <div>
          <div className="card-account-labels">
            <h3>{title}</h3>
            <span className="ccy">{currencies}</span>
            {activeAccount && activeAccount.cardTemplate !== "SINGLE" && (
              <span className="template-badge">{t(templates[activeAccount.cardTemplate])}</span>
            )}
            {activeAccount?.isArchived && <span className="ccy">{t("Archived")}</span>}
          </div>
        </div>
      </header>
      <div className="bank-pill-bar" role="tablist" aria-label={title}>
        <button
          type="button"
          role="tab"
          aria-selected={activeId === "all"}
          onClick={() => setActiveId("all")}
        >
          {t("All")}
        </button>
        {accounts.map((account) => (
          <button
            type="button"
            role="tab"
            key={account.id}
            aria-selected={activeId === account.id}
            onClick={() => setActiveId(account.id)}
          >
            <Icon size={14} />
            <span>{accountName(account)}</span>
          </button>
        ))}
      </div>
      <div className="account-card-foot">
        <div className="card-links">
          <AccountLink href={accountLedgerUrl(targetAccount.id)} go={go}>
            <BookOpen size={15} />
            {t("Transactions")}
          </AccountLink>
          {canAddEntry(targetAccount) && (
            <AccountLink href={entryUrl} go={go}>
              <Plus size={15} />
              {t("Add entry")}
            </AccountLink>
          )}
          {!targetAccount.isArchived && targetAccount.subtype === "INVESTMENT" && (
            <AccountLink href={entryUrl + "&type=revalue"} go={go}>
              <ChartNoAxesColumnIncreasing size={15} />
              {t("Revalue")}
            </AccountLink>
          )}
          <button type="button" className="text-btn card-edit-btn" onClick={() => onEdit(targetAccount)}>
            <SlidersHorizontal size={14} />
            {t("Settings")}
          </button>
        </div>
        <div className="card-account-balance">
          {activeAccount ? (
            <>
              <strong>
                <Amount minor={activeAccount.origBalanceMinor} currency={activeAccount.currency} />
              </strong>
              {activeAccount.currency !== "CNY" && (
                <small>
                  <Amount minor={activeAccount.baseBalanceMinor} currency="CNY" /> CNY
                </small>
              )}
            </>
          ) : (
            <strong>
              <Amount minor={totalBase} currency="CNY" />
            </strong>
          )}
        </div>
      </div>
    </article>
  );
}

function AccountCard({
  account,
  go,
  onEdit,
}: {
  account: Account;
  go: Props["go"];
  onEdit: (account: Account) => void;
}) {
  const { t, accountName } = useI18n();
  const Icon = groups[roles[account.subtype]];
  const entryUrl = entryUrlFor(account);
  return (
    <article className="panel account-card">
      <header className="account-card-heading">
        <span className="card-account-icon">
          <Icon size={21} />
        </span>
        <div>
          <div className="card-account-labels">
            <h3>{accountName(account)}</h3>
            <span className="ccy">{account.currency}</span>
            {account.cardTemplate !== "SINGLE" && (
              <span className="template-badge">{t(templates[account.cardTemplate])}</span>
            )}
            {account.isArchived && <span className="ccy">{t("Archived")}</span>}
          </div>
          {account.walletGroup && <p className="sub">{account.walletGroup}</p>}
        </div>
      </header>
      <div className="account-card-foot">
        <div className="card-links">
          <AccountLink href={accountLedgerUrl(account.id)} go={go}>
            <BookOpen size={15} />
            {t("Transactions")}
          </AccountLink>
          {canAddEntry(account) && (
            <AccountLink href={entryUrl} go={go}>
              <Plus size={15} />
              {t("Add entry")}
            </AccountLink>
          )}
          {!account.isArchived && account.subtype === "INVESTMENT" && (
            <AccountLink href={entryUrl + "&type=revalue"} go={go}>
              <ChartNoAxesColumnIncreasing size={15} />
              {t("Revalue")}
            </AccountLink>
          )}
          <button type="button" className="text-btn card-edit-btn" onClick={() => onEdit(account)}>
            <SlidersHorizontal size={14} />
            {t("Settings")}
          </button>
        </div>
        <div className="card-account-balance">
          <strong>
            <Amount minor={account.origBalanceMinor} currency={account.currency} />
          </strong>
          {account.currency !== "CNY" && (
            <small>
              <Amount minor={account.baseBalanceMinor} currency="CNY" /> CNY
            </small>
          )}
        </div>
      </div>
    </article>
  );
}

function AccountList({ accounts, go }: Props) {
  const { t, accountName } = useI18n();
  function groupPanel(group: Group) {
    const rows = accounts.filter((a) => roles[a.subtype] === group && !a.walletGroup);
    return panel(t(group), rows, groups[group], group);
  }
  function panel(title: string, rows: Account[], Icon: typeof Banknote, key: string) {
    if (!rows.length) return null;
    return (
      <section className="panel account-group" key={key}>
        <h3>
          <span className="group-icon">
            <Icon size={17} />
          </span>
          {title}
        </h3>
        {rows.map(row)}
      </section>
    );
  }
  function row(a: Account) {
    return (
      <AccountLink key={a.id} className="account-row" href={accountLedgerUrl(a.id)} go={go}>
        <span className="account-name">
          {accountName(a)} <span className="ccy">{a.currency}</span>
          {a.isArchived && <small>{t("Archived")}</small>}
        </span>
        <span className="account-amount">
          <Amount minor={a.origBalanceMinor} currency={a.currency} />
          {a.currency !== "CNY" && (
            <small>
              <Amount minor={a.baseBalanceMinor} currency="CNY" /> CNY
            </small>
          )}
        </span>
        <ChevronRight size={15} />
      </AccountLink>
    );
  }
  return (
    <div className="account-grid">
      {financial.map(groupPanel)}
      {Array.from(walletGroups(accounts), ([group, rows]) =>
        panel(group, rows, Landmark, "wallet/" + group),
      )}
    </div>
  );
}

function AccountLedger({
  accounts,
  account,
  go,
  done,
  backGroup,
  onBack,
}: Props & { account: Account; done: (msg: Notice) => void; backGroup?: Group; onBack?: () => void }) {
  const { t, date, accountName } = useI18n();
  const [expanded, setExpanded] = useState("");
  const state = useLoad(account.id, () =>
    api<AccountEntry[]>("entries?" + new URLSearchParams({ accountId: account.id })),
  );
  const labels = new Map(accounts.map((a) => [a.id, accountName(a)]));
  const Icon = groups[roles[account.subtype]];
  const entryUrl = entryUrlFor(account);
  return (
    <>
      <button className="text-btn accounts-back" onClick={onBack ?? (() => go("/accounts"))}>
        <ArrowLeft size={15} />
        {backGroup ? t("Back to {value}", t(backGroup)) : t("All accounts")}
      </button>
      <section className="account-banner detail-banner">
        <div>
          <div className="card-caption">
            <Icon size={18} />
            {t(roles[account.subtype])} <span className="ccy">{account.currency}</span>
            <span className="template-badge">{t(templates[account.cardTemplate])}</span>
            {account.isArchived && <span>{t("Archived")}</span>}
          </div>
          <h2>{accountName(account)}</h2>
          {canAddEntry(account) && (
            <div className="account-actions">
              <button className="primary" onClick={() => go(entryUrl)}>
                <Plus size={15} />
                {t("Add entry")}
              </button>
              {account.subtype === "INVESTMENT" && (
                <button className="secondary" onClick={() => go(entryUrl + "&type=revalue")}>
                  {t("Revalue investment")}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="balance-summary">
          <small>{t("Account balance")}</small>
          <strong className="account-total">
            <Amount minor={account.origBalanceMinor} currency={account.currency} />
          </strong>
          {account.currency !== "CNY" && (
            <span>
              {t("Booked CNY equivalent")} · <Amount minor={account.baseBalanceMinor} currency="CNY" />
            </span>
          )}
        </div>
      </section>
      <section className="panel activity account-history">
        <div className="section-heading">
          <h2>{t("Transactions")}</h2>
          <span className="sub">{t("All dates")}</span>
        </div>
        {state?.error ? (
          <Alert>{state.error}</Alert>
        ) : !state?.data ? (
          <p className="empty" role="status">
            {t("Loading transactions…")}
          </p>
        ) : state.data.length === 0 ? (
          <div className="empty">
            <BookOpen size={22} />
            {t("No transactions in this account")}
          </div>
        ) : (
          <>
            <div className="ledger-columns" aria-hidden="true">
              <span>{t("Date")}</span>
              <span>{t("Transaction")}</span>
              <span>{t("Amount")}</span>
            </div>
            {state.data.map((entry) => {
              const peers = [
                ...new Set(
                  entry.postings
                    .filter((p) => p.accountId !== account.id)
                    .map((p) => labels.get(p.accountId) ?? p.accountId),
                ),
              ];
              const open = expanded === entry.id;
              return (
                <div className="entry-row" key={entry.id}>
                  <button onClick={() => setExpanded(open ? "" : entry.id)} aria-expanded={open}>
                    <time dateTime={entry.entryDate}>{date(entry.entryDate)}</time>
                    <span className="entry-label">
                      <b>
                        <EntryDescription entry={entry} />
                      </b>
                      <small>
                        {t(names[entry.intentType])}
                        {peers.length > 0 && " · " + peers.join(", ")}
                      </small>
                    </span>
                    <span className={"movement" + (entry.accountOrigAmount > 0 ? " positive" : "")}>
                      <Amount minor={entry.accountOrigAmount} currency={account.currency} signed />
                    </span>
                    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <SettlementRow entry={entry} done={done} />
                  {open && <PostingTable accounts={accounts} lines={entry.postings} />}
                </div>
              );
            })}
          </>
        )}
      </section>
    </>
  );
}

function EditAccountModal({
  account,
  close,
  done,
}: {
  account: Account;
  close: () => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(account.name);
  const [cardTemplate, setCardTemplate] = useState<"SINGLE" | "GLOBAL_CNY">(
    account.cardTemplate === "GLOBAL_CNY" ? "GLOBAL_CNY" : "SINGLE",
  );
  const [markup, setMarkup] = useState((account.fxMarkupBps / 100).toFixed(2));
  const [isArchived, setIsArchived] = useState(account.isArchived);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canGlobalCny =
    account.currency === "CNY" &&
    ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(account.subtype) &&
    account.walletGroup === null;

  return (
    <Modal title={t("Account settings")} close={close}>
      <Form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          setBusy(true);
          try {
            await api(`accounts/${encodeURIComponent(account.id)}`, {
              method: "PATCH",
              body: {
                name: name.trim(),
                ...(canGlobalCny ? { cardTemplate } : {}),
                ...(canGlobalCny && cardTemplate === "GLOBAL_CNY"
                  ? { fxMarkupBps: minorUnits(markup, "CNY") }
                  : {}),
                ...(isArchived !== account.isArchived && { isArchived }),
              },
            });
            done();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert>{error}</Alert>}
        <label>
          {t("Account name")}
          <input required pattern=".*\S.*" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {canGlobalCny && (
          <label>
            {t("Card template")}
            <select
              value={cardTemplate}
              onChange={(e) => setCardTemplate(e.target.value as "SINGLE" | "GLOBAL_CNY")}
            >
              <option value="SINGLE">{t("Single currency")}</option>
              <option value="GLOBAL_CNY">{t("Global CNY card")}</option>
            </select>
          </label>
        )}
        {canGlobalCny && cardTemplate === "GLOBAL_CNY" && (
          <label>
            {t("FX markup (%)")}
            <input
              type="number"
              min="0"
              required
              step="0.01"
              value={markup}
              onChange={(e) => setMarkup(e.target.value)}
            />
          </label>
        )}
        <label className="archive-control">
          <input
            type="checkbox"
            disabled={["System accounts", "Fixed assets"].includes(roles[account.subtype])}
            checked={isArchived}
            onChange={(e) => setIsArchived(e.target.checked)}
          />
          {t("Archived")}
        </label>
        <div className="form-actions">
          <button type="button" className="secondary" onClick={close}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("Save")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}
