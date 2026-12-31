import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  BookOpen,
  Box,
  Building2,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronRight,
  Coins,
  CreditCard,
  Filter,
  Landmark,
  Plus,
  Receipt,
  Scale,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { Assets } from "./assets";
import { AddAccount } from "./add-account";
import {
  api,
  currencyStep,
  currentMonth,
  decimalAmount,
  fraction,
  funds,
  minorUnits,
  names,
  today,
  useLoad,
  type Account,
  type AccountEntry,
  type Bootstrap,
} from "./data";
import { currencySymbol, useI18n, type Label, type Notice } from "./i18n";
import { EntryActions, EntryDescription, PostingTable, SettlementRow } from "./ledger";
import type { NavigateOptions } from "./nav";
import { Alert, Form, Modal, Select } from "./ui";

const groups = {
  Cash: Banknote,
  Checking: Landmark,
  Saving: Coins,
  "Credit cards": CreditCard,
  "Loans & mortgages": Building2,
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
  LOAN: "Loans & mortgages",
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
const financial: Group[] = ["Cash", "Checking", "Saving", "Credit cards", "Loans & mortgages", "Receivable", "Investment"];
const categoryGroups: Group[] = ["Expenses", "Income"];
function groupLabel(group: Group): Label {
  return group === "Income" ? "Income categories" : group;
}
const subtypeForGroup: Partial<Record<Group, Account["subtype"]>> = {
  Cash: "CASH",
  Checking: "CHECKING",
  Saving: "SAVING",
  "Credit cards": "CREDIT",
  "Loans & mortgages": "LOAN",
  Receivable: "RECEIVABLE",
  Investment: "INVESTMENT",
  Expenses: "OPERATING_EXPENSE",
  Income: "OPERATING_INCOME",
};
function templateLabel(
  cardTemplate: Account["cardTemplate"],
  baseCurrency: string,
  t: (k: string, v?: string | number) => string,
) {
  if (cardTemplate === "GLOBAL_BASE" || cardTemplate === "GLOBAL_CNY") {
    return t("Global {value} card", baseCurrency);
  }
  if (cardTemplate === "MULTI_POCKET") return t("Multi-currency wallet");
  return t("Single currency");
}
const categoryUrl = (group: Group) =>
  group === "Fixed assets" ? "/accounts?tab=assets" : "/accounts?" + new URLSearchParams({ group });
const entryUrlFor = (account: Account) => "/entry?" + new URLSearchParams({ accountId: account.id });
export const accountLedgerUrl = (id: string) => "/accounts?" + new URLSearchParams({ accountId: id });
export const canAddEntry = (a: Account) =>
  funds(a) || (!a.isArchived && ["OPERATING_INCOME", "OPERATING_EXPENSE"].includes(a.subtype));

export function Amount({
  minor,
  currency,
  signed = false,
}: {
  minor: number | bigint;
  currency: string;
  signed?: boolean;
}) {
  const { locale, baseCurrency } = useI18n();
  const digits = fraction(currency);
  const units = BigInt(minor);
  const magnitude = units < 0n ? -units : units;
  const scale = 10n ** BigInt(digits);
  const whole = (magnitude / scale).toLocaleString(locale);
  const decimal = digits ? "." + String(magnitude % scale).padStart(digits, "0") : "";
  const sign = units < 0n ? "-" : signed && units > 0n ? "+" : "";
  const isBase = currency === baseCurrency;
  return (
    <>
      {sign}
      {isBase && currencySymbol(currency)}
      {whole}
      {decimal}
      {!isBase && " " + currency}
    </>
  );
}

type GoFn = (url: string, opts?: NavigateOptions) => void;

function AccountLink({
  href,
  go,
  navOptions,
  ...props
}: ComponentProps<"a"> & { href: string; go: GoFn; navOptions?: NavigateOptions }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
          event.preventDefault();
          go(href, navOptions);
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

export type AccountsUiState = {
  mobileCategory: Group | "ALL";
  setMobileCategory: (cat: Group | "ALL") => void;
  hideZero: boolean;
  setHideZero: (v: boolean) => void;
  recentAccountIds: string[];
  addRecentAccountIds: (ids: string[]) => void;
  activePockets: Record<string, string>;
  setActivePocket: (groupKey: string, pocketId: string) => void;
};

type WorkspaceProps = {
  version: number;
  data: Bootstrap;
  selected?: Account;
  desktop: boolean;
  assetsTab: boolean;
  requestedGroup: string | null;
  month: string;
  setMonth: (m: string) => void;
  asOf: string;
  archived: boolean;
  setArchived: (show: boolean) => void;
  uiState: AccountsUiState;
  go: GoFn;
  goBack: (fallback: string) => void;
  done: (msg: Notice) => void;
};

export function AccountsWorkspace({
  version,
  data,
  selected,
  desktop,
  assetsTab,
  requestedGroup,
  month,
  setMonth,
  asOf,
  archived,
  setArchived,
  uiState,
  go,
  goBack,
  done,
}: WorkspaceProps) {
  const { t, locale, date, money, accountName } = useI18n();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account>();
  const [reconciling, setReconciling] = useState<Account>();
  const [reimbursing, setReimbursing] = useState<Account>();
  const [filterOpen, setFilterOpen] = useState(false);
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({});
  const stickyAnchorRef = useRef<HTMLDivElement>(null);
  const filterWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filterOpen) return;
    const onDown = (e: PointerEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [filterOpen]);

  const { accounts: rawAccounts, asOfBalances, asOfOrigBalances, balanceSheet: sheet } = data;
  const accounts = asOfBalances
    ? rawAccounts.map((a) =>
        a.rootType === "ASSET" || a.rootType === "LIABILITY"
          ? {
              ...a,
              baseBalanceMinor: asOfBalances[a.id] ?? 0,
              origBalanceMinor: asOfOrigBalances?.[a.id] ?? a.origBalanceMinor,
            }
          : a,
      )
    : rawAccounts;
  const otherAssetsNet =
    sheet.netWorth - (sheet.liquidNetWorth + sheet.investmentNet + sheet.fixedNet + (sheet.loanNet ?? 0));
  const isHistorical = month !== currentMonth();

  // Compute sticky scroll anchor cleanly without bouncing back to page top.
  const stickyNavOpts = (): NavigateOptions => {
    const anchor = stickyAnchorRef.current;
    if (!anchor) return { replace: true, scroll: "preserve" };
    const topbarH = desktop ? 0 : (document.querySelector(".topbar")?.getBoundingClientRect().height ?? 52);
    const anchorY = anchor.getBoundingClientRect().top + window.scrollY - topbarH;
    return { replace: true, scroll: "sticky", stickyTop: Math.max(0, Math.round(anchorY)) };
  };

  if (!desktop && selected) {
    return (
      <>
        <AccountLedger
          version={version}
          account={selected}
          accounts={accounts}
          go={go}
          done={done}
          onEdit={setEditing}
          onReconcile={setReconciling}
          onReimburse={setReimbursing}
          onBack={() => goBack("/accounts")}
        />
        {editing && (
          <EditAccountModal
            account={editing}
            accounts={accounts}
            close={() => setEditing(undefined)}
            done={(deleted) => {
              const wasSelected = editing.id === selected.id;
              const isCat = editing.subtype === "OPERATING_EXPENSE" || editing.subtype === "OPERATING_INCOME";
              setEditing(undefined);
              if (deleted && wasSelected) goBack("/accounts");
              done(
                deleted
                  ? isCat
                    ? "Category deleted."
                    : "Account deleted."
                  : isCat
                    ? "Category updated."
                    : "Account updated.",
              );
            }}
          />
        )}
        {reconciling && (
          <ReconcileAccountModal
            account={reconciling}
            accounts={accounts}
            close={() => setReconciling(undefined)}
            done={(msg) => {
              setReconciling(undefined);
              done(msg);
            }}
          />
        )}
        {reimbursing && (
          <ReimburseAccountModal
            account={reimbursing}
            accounts={accounts}
            close={() => setReimbursing(undefined)}
            done={(msg) => {
              setReimbursing(undefined);
              done(msg);
            }}
          />
        )}
      </>
    );
  }

  const showArchived = archived || Boolean(selected?.isArchived);
  const allByGroup = new Map<Group, Account[]>();
  const filteredByGroup = new Map<Group, Account[]>();
  let hiddenZeroCount = 0;

  for (const account of accounts) {
    if (!showArchived && account.isArchived) continue;
    const group = roles[account.subtype];
    const allRows = allByGroup.get(group);
    if (allRows) allRows.push(account);
    else allByGroup.set(group, [account]);

    const isZero =
      account.origBalanceMinor === 0 &&
      !uiState.recentAccountIds.includes(account.id) &&
      selected?.id !== account.id;
    if (uiState.hideZero && isZero && financial.includes(group)) {
      hiddenZeroCount += 1;
      continue;
    }
    const visRows = filteredByGroup.get(group);
    if (visRows) visRows.push(account);
    else filteredByGroup.set(group, [account]);
  }

  const mainGroups: Group[] = [...financial.filter((group) => allByGroup.has(group)), "Fixed assets"];
  const allNavGroups: Group[] = [...mainGroups, ...categoryGroups];
  const desktopCategory: Group | "ALL" = selected
    ? roles[selected.subtype]
    : assetsTab
      ? "Fixed assets"
      : (allNavGroups.find((group) => group === requestedGroup) ?? "ALL");
  const isCategoryView = (group: Group | "ALL") => group === "Expenses" || group === "Income";
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  // Always compute group subtotals from all non-archived accounts so hiding zeros never distorts totals.
  const subtotal = (group: Group | "ALL") =>
    group === "ALL"
      ? financial.reduce((sum, g) => sum + (allByGroup.get(g) ?? []).reduce((s, a) => s + a.baseBalanceMinor, 0), 0)
      : group === "Fixed assets"
        ? sheet.fixedNet
        : (allByGroup.get(group) ?? []).reduce((sum, account) => sum + account.baseBalanceMinor, 0);

  const buyAsset = () => go("/entry?type=asset", { scroll: "top" });

  const assetsView = (
    <Assets
      month={month}
      asOf={asOf}
      assets={
        !showArchived
          ? data.assets.filter((a) => !a.disposedDate || a.disposedDate > asOf)
          : data.assets
      }
      accounts={accounts}
      onDisposedDate={(entryDate) => {
        if (entryDate > asOf && /^\d{4}-\d{2}/.test(entryDate)) {
          setMonth(entryDate.slice(0, 7));
        }
      }}
      go={go}
      done={done}
      add={buyAsset}
    />
  );

  const filterControl = (
    <div className="filter-menu-wrap" ref={filterWrapRef}>
      <button
        type="button"
        className={showArchived || uiState.hideZero ? "secondary filter-trigger is-active" : "secondary filter-trigger"}
        aria-expanded={filterOpen}
        onClick={() => setFilterOpen((v) => !v)}
      >
        <Filter size={14} />
        <span>{t("Filter options")}</span>
      </button>
      {filterOpen && (
        <div className="filter-popover">
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={uiState.hideZero}
              onChange={(e) => uiState.setHideZero(e.target.checked)}
            />
            <span>{t("Hide zero balances")}</span>
          </label>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => {
                setArchived(e.target.checked);
                if (!e.target.checked && selected?.isArchived) {
                  go(desktopCategory === "ALL" ? "/accounts" : categoryUrl(desktopCategory), { replace: true, scroll: "preserve" });
                }
              }}
            />
            <span>{t("Show archived")}</span>
          </label>
        </div>
      )}
    </div>
  );

  const renderGroupCards = (group: Group) => {
    const rawRows = filteredByGroup.get(group) ?? [];
    if (!rawRows.length) {
      return (
        <div className="panel empty">
          <strong>{t(isCategoryView(group) ? "No visible categories" : "No visible accounts")}</strong>
          {!isCategoryView(group) && hiddenZeroCount > 0 && (
            <button type="button" className="text-btn" onClick={() => uiState.setHideZero(false)}>
              {t("{value} zero-balance accounts hidden", hiddenZeroCount)}
            </button>
          )}
        </div>
      );
    }
    if (isCategoryView(group)) {
      const rowIds = new Set(rawRows.map((a) => a.id));
      const parents = rawRows
        .filter((a) => !a.parentId || !rowIds.has(a.parentId))
        .sort((a, b) => accountName(a).localeCompare(accountName(b), locale));
      const childrenByParent = new Map<string, Account[]>();
      for (const a of rawRows) {
        if (!a.parentId || !rowIds.has(a.parentId)) continue;
        const list = childrenByParent.get(a.parentId) ?? [];
        list.push(a);
        childrenByParent.set(a.parentId, list);
      }
      const collectDescendants = (rootId: string): Account[] => {
        const result: Account[] = [];
        const visited = new Set<string>([rootId]);
        const walk = (pid: string) => {
          const kids = (childrenByParent.get(pid) ?? [])
            .slice()
            .sort((a, b) => accountName(a).localeCompare(accountName(b), locale));
          for (const child of kids) {
            if (visited.has(child.id)) continue;
            visited.add(child.id);
            result.push(child);
            walk(child.id);
          }
        };
        walk(rootId);
        return result;
      };
      const trees = parents.map((parent) => ({
        parent,
        children: collectDescendants(parent.id),
      }));
      const expandable = trees.filter((item) => item.children.length > 0);
      const allExpanded =
        expandable.length > 0 && expandable.every((item) => Boolean(expandedCategories[item.parent.id]));

      return (
        <div className="category-tree-wrap">
          {expandable.length > 0 && (
            <div className="category-tree-toolbar">
              <button
                type="button"
                className="text-btn"
                onClick={() =>
                  setExpandedCategories((prev) => {
                    const next = { ...prev };
                    for (const item of expandable) {
                      next[item.parent.id] = !allExpanded;
                    }
                    return next;
                  })
                }
              >
                {t(allExpanded ? "Collapse all" : "Expand all")}
              </button>
            </div>
          )}
          <div className="account-card-list category-tree-list">
            {trees.map(({ parent, children }) => (
              <CategoryGroupCard
                key={parent.id}
                parent={parent}
                childrenList={children}
                expanded={Boolean(expandedCategories[parent.id])}
                onToggle={() =>
                  setExpandedCategories((prev) => ({
                    ...prev,
                    [parent.id]: !prev[parent.id],
                  }))
                }
                accountById={accountById}
                go={go}
                onEdit={setEditing}
              />
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="account-card-list">
        {groupCategoryAccounts(rawRows, group).map((item) =>
          item.accounts.length === 1 ? (
            <AccountCard
              key={item.accounts[0].id}
              account={item.accounts[0]}
              go={go}
              onEdit={setEditing}
              onReconcile={setReconciling}
            />
          ) : (
            <BankGroupCard
              key={item.key}
              groupKey={item.key}
              title={item.title}
              category={group}
              accounts={item.accounts}
              activeId={uiState.activePockets[item.key] ?? "all"}
              setActiveId={(id) => uiState.setActivePocket(item.key, id)}
              go={go}
              onEdit={setEditing}
              onReconcile={setReconciling}
            />
          ),
        )}
      </div>
    );
  };

  const hasFinancialAccounts = financial.some((g) => allByGroup.has(g));
  const emptyFinancialAccounts = (
    <div className="panel empty accounts-empty-card">
      <div className="accounts-empty-icon">
        <Wallet size={22} />
      </div>
      <strong>{t("No accounts yet")}</strong>
      <p className="sub">
        {t("Add your first bank card, cash wallet, credit card, or investment account to start tracking.")}
      </p>
      <button type="button" className="primary" onClick={() => setAdding(true)}>
        <Plus size={15} />
        {t("Add Card / Account")}
      </button>
    </div>
  );

  // Mobile category selection respects ?group=... deep link when present.
  const mobileAllowedGroups: Group[] = [...financial, ...categoryGroups];
  const effectiveMobileCategory: Group | "ALL" =
    requestedGroup && mobileAllowedGroups.includes(requestedGroup as Group)
      ? (requestedGroup as Group)
      : uiState.mobileCategory;
  const mobileGroupsToShow: Group[] =
    effectiveMobileCategory === "ALL"
      ? financial.filter((g) => allByGroup.has(g))
      : allByGroup.has(effectiveMobileCategory) || categoryGroups.includes(effectiveMobileCategory)
        ? [effectiveMobileCategory]
        : [];

  return (
    <>
      {desktop ? (
        <div className="accounts-workspace">
          <section className="account-directory" aria-label={t("Account directory")}>
            <dl className="rail-totals" aria-label={t("Net worth as of {value}", date(asOf))}>
              <div>
                <dt>
                  {t("Net Worth")}
                  {isHistorical && <span className="inline-date-tag">{date(asOf)}</span>}
                </dt>
                <dd>{money(sheet.netWorth)}</dd>
              </div>
              <div>
                <dt>{t("Liquid")}</dt>
                <dd>{money(sheet.liquidNetWorth)}</dd>
              </div>
              <div>
                <dt>{t("Invest")}</dt>
                <dd>{money(sheet.investmentNet)}</dd>
              </div>
              <div>
                <dt>{t("Fixed")}</dt>
                <dd>{money(sheet.fixedNet)}</dd>
              </div>
              {(sheet.loanNet ?? 0) !== 0 && (
                <div>
                  <dt>{t("Loans")}</dt>
                  <dd>{money(sheet.loanNet ?? 0)}</dd>
                </div>
              )}
              {otherAssetsNet !== 0 && (
                <div>
                  <dt>{t("Other assets")}</dt>
                  <dd>{money(otherAssetsNet)}</dd>
                </div>
              )}
            </dl>
            <nav className="category-nav" aria-label={t("Account categories")}>
              <AccountLink
                go={go}
                navOptions={{ replace: true, scroll: "preserve" }}
                href="/accounts"
                className="category-link"
                aria-current={desktopCategory === "ALL" ? "page" : undefined}
              >
                <Wallet size={16} />
                <span>{t("All accounts")}</span>
                <strong>{money(subtotal("ALL"))}</strong>
              </AccountLink>
              {mainGroups.map((group) => {
                const Icon = groups[group];
                return (
                  <AccountLink
                    go={go}
                    navOptions={{ replace: true, scroll: "preserve" }}
                    href={categoryUrl(group)}
                    className="category-link"
                    key={group}
                    aria-current={desktopCategory === group ? "page" : undefined}
                  >
                    <Icon size={16} />
                    <span>{t(group)}</span>
                    <strong>{money(subtotal(group))}</strong>
                  </AccountLink>
                );
              })}
              <div className="category-nav-divider" role="separator" />
              <span className="category-nav-label">{t("Categories")}</span>
              {categoryGroups.map((group) => {
                const Icon = groups[group];
                const count = (allByGroup.get(group) ?? []).length;
                return (
                  <AccountLink
                    go={go}
                    navOptions={{ replace: true, scroll: "preserve" }}
                    href={categoryUrl(group)}
                    className="category-link"
                    key={group}
                    aria-current={desktopCategory === group ? "page" : undefined}
                  >
                    <Icon size={16} />
                    <span>{t(groupLabel(group))}</span>
                    <strong className="category-count">{count}</strong>
                  </AccountLink>
                );
              })}
            </nav>
          </section>
          <section
            className="category-pane"
            aria-label={t(desktopCategory === "ALL" ? "All accounts" : groupLabel(desktopCategory))}
          >
            <header className="category-header">
              <div>
                <h2>{t(desktopCategory === "ALL" ? "All accounts" : groupLabel(desktopCategory))}</h2>
                <p>
                  {isCategoryView(desktopCategory) ? (
                    <span>{t("{value} categories", (filteredByGroup.get(desktopCategory as Group) ?? []).length)}</span>
                  ) : (
                    <>
                      {t("Balance")} <strong>{money(subtotal(desktopCategory))}</strong>
                    </>
                  )}
                </p>
              </div>
              <div className="accounts-controls">
                {desktopCategory !== "Fixed assets" && filterControl}
                {desktopCategory !== "Fixed assets" && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setAdding(true)}
                  >
                    <Plus size={15} />
                    {t(isCategoryView(desktopCategory) ? "Add category" : "Add Card / Account")}
                  </button>
                )}
              </div>
            </header>
            {selected ? (
              <div className="ledger-pane">
                <AccountLedger
                  version={version}
                  key={selected.id}
                  accounts={accounts}
                  account={selected}
                  go={go}
                  done={done}
                  onEdit={setEditing}
                  onReconcile={setReconciling}
                  onReimburse={setReimbursing}
                  backGroup={desktopCategory === "ALL" ? undefined : desktopCategory}
                  onBack={() => {
                    if (selected.isArchived) setArchived(true);
                    goBack(desktopCategory === "ALL" ? "/accounts" : categoryUrl(desktopCategory));
                  }}
                />
              </div>
            ) : desktopCategory === "Fixed assets" ? (
              assetsView
            ) : desktopCategory === "ALL" ? (
              !hasFinancialAccounts ? (
                emptyFinancialAccounts
              ) : (
                <div className="mobile-groups-stack">
                  {financial
                    .filter((g) => allByGroup.has(g))
                    .map((group) => {
                      const Icon = groups[group];
                      return (
                        <section key={group} className="mobile-group-section">
                          <header className="mobile-group-head">
                            <div className="mobile-group-title">
                              <span className="group-icon">
                                <Icon size={15} />
                              </span>
                              <h3>{t(group)}</h3>
                            </div>
                            <strong>{money(subtotal(group))}</strong>
                          </header>
                          {renderGroupCards(group)}
                        </section>
                      );
                    })}
                </div>
              )
            ) : (
              renderGroupCards(desktopCategory)
            )}
          </section>
        </div>
      ) : (
        <div className="accounts-mobile">
          <section className="net-worth-strip" aria-label={t("Net worth as of {value}", date(asOf))}>
            <div className="strip-top">
              <div>
                <span className="strip-label">{t("Net worth")}</span>
                <strong className="strip-total">{money(sheet.netWorth)}</strong>
              </div>
              {isHistorical ? (
                <button
                  type="button"
                  className="strip-date-pill"
                  onClick={() => setMonth(currentMonth())}
                >
                  {t("As of {value}", date(asOf))} · {t("Back to this month")}
                </button>
              ) : (
                <span className="strip-asof">{t("As of {value}", date(asOf))}</span>
              )}
            </div>
            <div className="strip-metrics">
              <div>
                <span>{t("Liquid")}</span>
                <b>{money(sheet.liquidNetWorth)}</b>
              </div>
              <div>
                <span>{t("Invest")}</span>
                <b>{money(sheet.investmentNet)}</b>
              </div>
              <div>
                <span>{t("Fixed")}</span>
                <b>{money(sheet.fixedNet)}</b>
              </div>
              {(sheet.loanNet ?? 0) !== 0 && (
                <div>
                  <span>{t("Loans")}</span>
                  <b>{money(sheet.loanNet ?? 0)}</b>
                </div>
              )}
              {otherAssetsNet !== 0 && (
                <div>
                  <span>{t("Other assets")}</span>
                  <b>{money(otherAssetsNet)}</b>
                </div>
              )}
            </div>
          </section>

          <div ref={stickyAnchorRef} className="accounts-sticky-bar">
            <div className="account-segments" role="group" aria-label={t("Accounts")}>
              <button
                type="button"
                aria-pressed={!assetsTab}
                onClick={() => {
                  if (assetsTab) go("/accounts", stickyNavOpts());
                }}
              >
                {t("Financial accounts")}
              </button>
              <button
                type="button"
                aria-pressed={assetsTab}
                onClick={() => {
                  if (!assetsTab) go("/accounts?tab=assets", stickyNavOpts());
                }}
              >
                {t("Fixed assets")}
              </button>
            </div>
            {!assetsTab && (
              <div className="sticky-bar-actions">
                {filterControl}
                <button
                  type="button"
                  className="primary compact-add-btn"
                  onClick={() => setAdding(true)}
                >
                  <Plus size={15} />
                  {t("Add Card / Account")}
                </button>
              </div>
            )}
          </div>

          {assetsTab ? (
            <div className="mobile-assets-section">{assetsView}</div>
          ) : (
            <div className="mobile-accounts-section">
              <div className="filter-pills mobile-cat-pills" role="group" aria-label={t("Account categories")}>
                <button
                  type="button"
                  className="filter-pill"
                  aria-pressed={effectiveMobileCategory === "ALL"}
                  onClick={() => {
                    uiState.setMobileCategory("ALL");
                    if (requestedGroup) go("/accounts", stickyNavOpts());
                  }}
                >
                  {t("All")}
                </button>
                {financial
                  .filter((g) => allByGroup.has(g))
                  .map((g) => (
                    <button
                      key={g}
                      type="button"
                      className="filter-pill"
                      aria-pressed={effectiveMobileCategory === g}
                      onClick={() => {
                        uiState.setMobileCategory(g);
                        if (requestedGroup) go("/accounts", stickyNavOpts());
                      }}
                    >
                      {t(g)}
                    </button>
                  ))}
                {categoryGroups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className="filter-pill"
                    aria-pressed={effectiveMobileCategory === g}
                    onClick={() => {
                      uiState.setMobileCategory(g);
                      if (requestedGroup) go("/accounts", stickyNavOpts());
                    }}
                  >
                    {t(groupLabel(g))}
                  </button>
                ))}
              </div>

              {effectiveMobileCategory === "ALL" && !hasFinancialAccounts && emptyFinancialAccounts}

              {mobileGroupsToShow.map((group) => {
                const Icon = groups[group];
                const rows = filteredByGroup.get(group) ?? [];
                if (!rows.length && effectiveMobileCategory === "ALL") return null;
                return (
                  <section className="mobile-account-group" key={group}>
                    <header className="mobile-group-head">
                      <span className="mobile-group-title">
                        <span className="group-icon">
                          <Icon size={15} />
                        </span>
                        <h3>{t(groupLabel(group))}</h3>
                      </span>
                      <strong>
                        {isCategoryView(group)
                          ? t("{value} categories", rows.length)
                          : money(subtotal(group))}
                      </strong>
                    </header>
                    {renderGroupCards(group)}
                  </section>
                );
              })}

              {hiddenZeroCount > 0 && (
                <div className="hidden-zero-foot">
                  <button type="button" className="text-btn" onClick={() => uiState.setHideZero(false)}>
                    {t("{value} zero-balance accounts hidden", hiddenZeroCount)}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {adding && (
        <AddAccount
          accounts={accounts}
          defaultSubtype={
            (desktop
              ? desktopCategory !== "ALL"
                ? subtypeForGroup[desktopCategory]
                : undefined
              : effectiveMobileCategory !== "ALL"
                ? subtypeForGroup[effectiveMobileCategory]
                : undefined) ?? "CASH"
          }
          close={() => setAdding(false)}
          done={(createdIds, isCategory) => {
            if (createdIds?.length) uiState.addRecentAccountIds(createdIds);
            setAdding(false);
            done(isCategory ? "Category created." : "Account created.");
          }}
        />
      )}
      {editing && (
        <EditAccountModal
          account={editing}
          accounts={accounts}
          close={() => setEditing(undefined)}
          done={(deleted) => {
            const wasSelected = selected?.id === editing.id;
            const isCat = editing.subtype === "OPERATING_EXPENSE" || editing.subtype === "OPERATING_INCOME";
            const group = roles[editing.subtype];
            setEditing(undefined);
            if (deleted && wasSelected) {
              goBack(categoryUrl(group));
            }
            done(
              deleted
                ? isCat
                  ? "Category deleted."
                  : "Account deleted."
                : isCat
                  ? "Category updated."
                  : "Account updated.",
            );
          }}
        />
      )}
      {reconciling && (
        <ReconcileAccountModal
          account={reconciling}
          accounts={accounts}
          close={() => setReconciling(undefined)}
          done={(msg) => {
            setReconciling(undefined);
            done(msg);
          }}
        />
      )}
      {reimbursing && (
        <ReimburseAccountModal
          account={reimbursing}
          accounts={accounts}
          close={() => setReimbursing(undefined)}
          done={(msg) => {
            setReimbursing(undefined);
            done(msg);
          }}
        />
      )}
    </>
  );
}

const bankMergeCategories = new Set<Group>(["Checking", "Saving", "Credit cards"]);

function currencySuffixPrefix(account: Account): string {
  const match = account.name.trim().match(/^(.+?)\s+([A-Z]{3})$/);
  if (!match) return "";
  const [, prefix, code] = match;
  if (code !== account.currency) return "";
  return prefix.trim();
}

function groupCategoryAccounts(accounts: Account[], category: Group) {
  const prefixCurrencies = new Map<string, Set<string>>();
  if (bankMergeCategories.has(category)) {
    for (const account of accounts) {
      if (account.walletGroup) continue;
      const prefix = currencySuffixPrefix(account);
      if (!prefix) continue;
      const set = prefixCurrencies.get(prefix) ?? new Set<string>();
      set.add(account.currency);
      prefixCurrencies.set(prefix, set);
    }
  }

  const buckets = new Map<string, { key: string; title: string; accounts: Account[] }>();
  for (const account of accounts) {
    if (account.walletGroup) {
      const key = `wallet:${category}:${account.walletGroup}`;
      const existing = buckets.get(key);
      if (existing) existing.accounts.push(account);
      else buckets.set(key, { key, title: account.walletGroup, accounts: [account] });
      continue;
    }
    const prefix = bankMergeCategories.has(category) ? currencySuffixPrefix(account) : "";
    const shouldMerge = Boolean(prefix && (prefixCurrencies.get(prefix)?.size ?? 0) >= 2);
    const key = shouldMerge ? `bank:${category}:${prefix}` : `single:${account.id}`;
    const existing = buckets.get(key);
    if (existing) existing.accounts.push(account);
    else buckets.set(key, { key, title: shouldMerge ? prefix : account.name, accounts: [account] });
  }
  return Array.from(buckets.values());
}

function pocketLabel(account: Account, title: string, accounts: Account[]) {
  const duplicateNames = accounts.filter((a) => a.name === account.name).length > 1;
  const duplicateCurrency = accounts.filter((a) => a.currency === account.currency).length > 1;
  if (account.name === title || duplicateNames) {
    return duplicateCurrency ? `${account.currency} · ${account.id}` : account.currency;
  }
  if (!duplicateCurrency) {
    return account.currency;
  }
  return `${account.currency} · ${account.name}`;
}

function canReconcileAccount(account: Account) {
  return (
    !account.isArchived &&
    ["CASH", "CHECKING", "SAVING", "CREDIT", "LOAN", "RECEIVABLE"].includes(account.subtype)
  );
}

function BankGroupCard({
  groupKey,
  title,
  category,
  accounts,
  activeId,
  setActiveId,
  go,
  onEdit,
  onReconcile,
}: {
  groupKey: string;
  title: string;
  category: Group;
  accounts: Account[];
  activeId: string;
  setActiveId: (id: string) => void;
  go: GoFn;
  onEdit: (account: Account) => void;
  onReconcile: (account: Account) => void;
}) {
  const { t, money, accountName, baseCurrency } = useI18n();
  const Icon = groups[category];
  const activeAccount = accounts.find((a) => a.id === activeId);
  const effectiveActiveId = activeAccount ? activeAccount.id : "all";
  const currencies = [...new Set(accounts.map((a) => a.currency))].join(" · ");
  const totalBase = accounts.reduce((sum, a) => sum + a.baseBalanceMinor, 0);

  return (
    <article className="panel account-card bank-group-card" data-group-key={groupKey}>
      <header className="account-card-heading">
        <span className="card-account-icon">
          <Icon size={20} />
        </span>
        <div className="card-account-head-meta">
          <div className="card-account-labels">
            <h3>{title}</h3>
            <span className="ccy">{currencies}</span>
            {activeAccount && activeAccount.cardTemplate !== "SINGLE" && (
              <span className="template-badge">{templateLabel(activeAccount.cardTemplate, baseCurrency, t)}</span>
            )}
            {activeAccount &&
              ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(activeAccount.subtype) &&
              !activeAccount.includeInLiquid && <span className="ccy">{t("Non-liquid")}</span>}
            {activeAccount?.isArchived && <span className="ccy">{t("Archived")}</span>}
          </div>
        </div>
        {!activeAccount && (
          <div className="card-account-balance">
            <strong>{money(totalBase)}</strong>
          </div>
        )}
      </header>

      <div className="bank-pill-bar" role="tablist" aria-label={title}>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveActiveId === "all"}
          onClick={() => setActiveId("all")}
        >
          {t("All")}
        </button>
        {accounts.map((account) => (
          <button
            type="button"
            role="tab"
            key={account.id}
            aria-selected={effectiveActiveId === account.id}
            onClick={() => setActiveId(account.id)}
          >
            <span>{pocketLabel(account, title, accounts)}</span>
          </button>
        ))}
      </div>

      {activeAccount ? (
        <div className="account-card-foot">
          <div className="card-links">
            <AccountLink href={accountLedgerUrl(activeAccount.id)} go={go} navOptions={{ scroll: "top" }}>
              <BookOpen size={15} />
              {t("Transactions")}
            </AccountLink>
            {canAddEntry(activeAccount) && (
              <AccountLink href={entryUrlFor(activeAccount)} go={go} navOptions={{ scroll: "top" }}>
                <Plus size={15} />
                {t("Add entry")}
              </AccountLink>
            )}
            {!activeAccount.isArchived && activeAccount.subtype === "INVESTMENT" && (
              <AccountLink
                href={entryUrlFor(activeAccount) + "&type=revalue"}
                go={go}
                navOptions={{ scroll: "top" }}
              >
                <ChartNoAxesColumnIncreasing size={15} />
                {t("Revalue")}
              </AccountLink>
            )}
            {canReconcileAccount(activeAccount) && (
              <button
                type="button"
                className="text-btn card-edit-btn"
                onClick={() => onReconcile(activeAccount)}
              >
                <Scale size={14} />
                {t("Reconcile")}
              </button>
            )}
            <button
              type="button"
              className="text-btn card-edit-btn"
              onClick={() => onEdit(activeAccount)}
            >
              <SlidersHorizontal size={14} />
              {t("Settings")}
            </button>
          </div>
          <div className="card-account-balance">
            <strong>
              <Amount minor={activeAccount.origBalanceMinor} currency={activeAccount.currency} />
            </strong>
            {activeAccount.currency !== baseCurrency && (
              <small>
                {t("Booked {value} equivalent", baseCurrency)} ·{" "}
                <Amount minor={activeAccount.baseBalanceMinor} currency={baseCurrency} />
              </small>
            )}
          </div>
        </div>
      ) : (
        <div className="pocket-list" aria-label={t("Select a pocket to manage")}>
          {accounts.map((account) => (
            <div className="pocket-row" key={account.id}>
              <AccountLink
                className="pocket-row-link"
                href={accountLedgerUrl(account.id)}
                go={go}
                navOptions={{ scroll: "top" }}
              >
                <span className="pocket-row-main">
                  <span className="ccy">{account.currency}</span>
                  <span className="pocket-row-name">
                    {accountName(account) === title ? `${title} · ${account.currency}` : accountName(account)}
                  </span>
                  {["CASH", "CHECKING", "SAVING", "CREDIT"].includes(account.subtype) &&
                    !account.includeInLiquid && <span className="ccy">{t("Non-liquid")}</span>}
                  {account.isArchived && <span className="ccy">{t("Archived")}</span>}
                </span>
                <span className="pocket-row-balance">
                  <b>
                    <Amount minor={account.origBalanceMinor} currency={account.currency} />
                  </b>
                  {account.currency !== baseCurrency && (
                    <small>
                      <Amount minor={account.baseBalanceMinor} currency={baseCurrency} />
                    </small>
                  )}
                </span>
                <ChevronRight size={15} className="pocket-chevron" />
              </AccountLink>
              <button
                type="button"
                className="icon-btn pocket-edit-btn"
                aria-label={`${accountName(account)} ${t("Settings")}`}
                onClick={() => onEdit(account)}
              >
                <SlidersHorizontal size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function CategoryGroupCard({
  parent,
  childrenList,
  expanded,
  onToggle,
  accountById,
  go,
  onEdit,
}: {
  parent: Account;
  childrenList: Account[];
  expanded: boolean;
  onToggle: () => void;
  accountById: Map<string, Account>;
  go: GoFn;
  onEdit: (account: Account) => void;
}) {
  const { t, accountName } = useI18n();
  const Icon = groups[roles[parent.subtype]];
  const hasChildren = childrenList.length > 0;

  if (!hasChildren) {
    return (
      <article className="panel category-tree-card is-leaf">
        <div className="category-tree-head-row">
          <AccountLink
            className="category-tree-leaf-link"
            href={accountLedgerUrl(parent.id)}
            go={go}
            navOptions={{ scroll: "top" }}
          >
            <span className="card-account-icon category-tree-icon">
              <Icon size={17} />
            </span>
            <span className="category-tree-title-wrap">
              <strong>{accountName(parent)}</strong>
              {parent.isArchived && <span className="ccy">{t("Archived")}</span>}
            </span>
            <ChevronRight size={15} className="pocket-chevron" />
          </AccountLink>
          <div className="category-row-actions">
            {canAddEntry(parent) && (
              <AccountLink
                className="icon-btn pocket-edit-btn desktop-only-action"
                href={entryUrlFor(parent)}
                go={go}
                navOptions={{ scroll: "top" }}
                aria-label={`${accountName(parent)} ${t("Add entry")}`}
              >
                <Plus size={14} />
              </AccountLink>
            )}
            <button
              type="button"
              className="icon-btn pocket-edit-btn"
              aria-label={`${accountName(parent)} ${t("Settings")}`}
              onClick={() => onEdit(parent)}
            >
              <SlidersHorizontal size={14} />
            </button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="panel category-tree-card">
      <div className="category-tree-head-row">
        <button
          type="button"
          className="category-tree-toggle"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="category-tree-chevron" aria-hidden="true">
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </span>
          <span className="card-account-icon category-tree-icon">
            <Icon size={17} />
          </span>
          <span className="category-tree-title-wrap">
            <strong>{accountName(parent)}</strong>
            <span className="ccy">{childrenList.length}</span>
            {parent.isArchived && <span className="ccy">{t("Archived")}</span>}
          </span>
        </button>
        <div className="category-row-actions">
          <AccountLink
            className="icon-btn pocket-edit-btn"
            href={accountLedgerUrl(parent.id)}
            go={go}
            navOptions={{ scroll: "top" }}
            aria-label={`${accountName(parent)} ${t("Transactions")}`}
          >
            <BookOpen size={14} />
          </AccountLink>
          <button
            type="button"
            className="icon-btn pocket-edit-btn"
            aria-label={`${accountName(parent)} ${t("Settings")}`}
            onClick={() => onEdit(parent)}
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="pocket-list category-children-list">
          {childrenList.map((child) => {
            const directParent =
              child.parentId && child.parentId !== parent.id ? accountById.get(child.parentId) : undefined;
            return (
              <div className="pocket-row category-child-row" key={child.id}>
                <AccountLink
                  className="pocket-row-link"
                  href={accountLedgerUrl(child.id)}
                  go={go}
                  navOptions={{ scroll: "top" }}
                >
                  <span className="pocket-row-main">
                    <span className="pocket-row-name">{accountName(child)}</span>
                    {directParent && <span className="template-badge">{accountName(directParent)}</span>}
                    {child.isArchived && <span className="ccy">{t("Archived")}</span>}
                  </span>
                  <ChevronRight size={15} className="pocket-chevron" />
                </AccountLink>
                {canAddEntry(child) && (
                  <AccountLink
                    className="icon-btn pocket-edit-btn desktop-only-action"
                    href={entryUrlFor(child)}
                    go={go}
                    navOptions={{ scroll: "top" }}
                    aria-label={`${accountName(child)} ${t("Add entry")}`}
                  >
                    <Plus size={14} />
                  </AccountLink>
                )}
                <button
                  type="button"
                  className="icon-btn pocket-edit-btn"
                  aria-label={`${accountName(child)} ${t("Settings")}`}
                  onClick={() => onEdit(child)}
                >
                  <SlidersHorizontal size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

function AccountCard({
  account,
  parentName,
  go,
  onEdit,
  onReconcile,
}: {
  account: Account;
  parentName?: string;
  go: GoFn;
  onEdit: (account: Account) => void;
  onReconcile: (account: Account) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const Icon = groups[roles[account.subtype]];
  const entryUrl = entryUrlFor(account);
  const isCategory = account.subtype === "OPERATING_EXPENSE" || account.subtype === "OPERATING_INCOME";
  const showWalletSub = Boolean(account.walletGroup && account.walletGroup !== account.name);
  return (
    <article className={"panel account-card single-account-card" + (parentName ? " is-subcategory" : "")}>
      <div className="account-card-top">
        <AccountLink
          className="account-card-main-link"
          href={accountLedgerUrl(account.id)}
          go={go}
          navOptions={{ scroll: "top" }}
        >
          <span className="card-account-icon">
            <Icon size={19} />
          </span>
          <div className="card-account-head-meta">
            <div className="card-account-labels">
              <h3>{accountName(account)}</h3>
              {!isCategory && <span className="ccy">{account.currency}</span>}
              {parentName && <span className="template-badge">{parentName}</span>}
              {account.cardTemplate !== "SINGLE" && (
                <span className="template-badge">{templateLabel(account.cardTemplate, baseCurrency, t)}</span>
              )}
              {["CASH", "CHECKING", "SAVING", "CREDIT"].includes(account.subtype) &&
                !account.includeInLiquid && <span className="ccy">{t("Non-liquid")}</span>}
              {account.isArchived && <span className="ccy">{t("Archived")}</span>}
            </div>
            {showWalletSub && <p className="sub">{account.walletGroup}</p>}
          </div>
          {!isCategory && (
            <div className="card-account-balance">
              <strong>
                <Amount minor={account.origBalanceMinor} currency={account.currency} />
              </strong>
              {account.currency !== baseCurrency && (
                <small>
                  <Amount minor={account.baseBalanceMinor} currency={baseCurrency} />
                </small>
              )}
            </div>
          )}
        </AccountLink>
      </div>

      <div className="account-card-foot desktop-card-actions">
        <div className="card-links">
          <AccountLink href={accountLedgerUrl(account.id)} go={go} navOptions={{ scroll: "top" }}>
            <BookOpen size={15} />
            {t("Transactions")}
          </AccountLink>
          {canAddEntry(account) && (
            <AccountLink href={entryUrl} go={go} navOptions={{ scroll: "top" }}>
              <Plus size={15} />
              {t("Add entry")}
            </AccountLink>
          )}
          {!account.isArchived && account.subtype === "INVESTMENT" && (
            <AccountLink href={entryUrl + "&type=revalue"} go={go} navOptions={{ scroll: "top" }}>
              <ChartNoAxesColumnIncreasing size={15} />
              {t("Revalue")}
            </AccountLink>
          )}
          {canReconcileAccount(account) && (
            <button type="button" className="text-btn card-edit-btn" onClick={() => onReconcile(account)}>
              <Scale size={14} />
              {t("Reconcile")}
            </button>
          )}
          <button type="button" className="text-btn card-edit-btn" onClick={() => onEdit(account)}>
            <SlidersHorizontal size={14} />
            {t("Settings")}
          </button>
        </div>
      </div>
    </article>
  );
}

function AccountLedger({
  version,
  accounts,
  account,
  go,
  done,
  onEdit,
  onReconcile,
  onReimburse,
  backGroup,
  onBack,
}: {
  version: number;
  accounts: Account[];
  account: Account;
  go: GoFn;
  done: (msg: Notice) => void;
  onEdit: (account: Account) => void;
  onReconcile: (account: Account) => void;
  onReimburse: (account: Account) => void;
  backGroup?: Group;
  onBack: () => void;
}) {
  const { t, date, accountName, baseCurrency } = useI18n();
  const [expanded, setExpanded] = useState("");
  const state = useLoad(
    account.id + "/" + version,
    () => api<AccountEntry[]>("entries?" + new URLSearchParams({ accountId: account.id })),
    { keepPrevious: false },
  );
  const labels = new Map(accounts.map((a) => [a.id, accountName(a)]));
  const Icon = groups[roles[account.subtype]];
  const entryUrl = entryUrlFor(account);

  return (
    <>
      <button type="button" className="text-btn accounts-back" onClick={onBack}>
        <ArrowLeft size={15} />
        {backGroup ? t("Back to {value}", t(groupLabel(backGroup))) : t("All accounts")}
      </button>
      <section className="account-banner detail-banner">
        <div className="detail-banner-info">
          <div className="card-caption">
            <Icon size={17} />
            {t(roles[account.subtype])} <span className="ccy">{account.currency}</span>
            {account.cardTemplate !== "SINGLE" && (
              <span className="template-badge">{templateLabel(account.cardTemplate, baseCurrency, t)}</span>
            )}
            {["CASH", "CHECKING", "SAVING", "CREDIT"].includes(account.subtype) &&
              !account.includeInLiquid && <span className="ccy">{t("Non-liquid")}</span>}
            {account.isArchived && <span className="ccy">{t("Archived")}</span>}
          </div>
          <h2>{accountName(account)}</h2>
          <div className="account-actions">
            {canAddEntry(account) && (
              <button type="button" className="primary" onClick={() => go(entryUrl, { scroll: "top" })}>
                <Plus size={15} />
                {t("Add entry")}
              </button>
            )}
            {canAddEntry(account) && account.subtype === "INVESTMENT" && (
              <button
                type="button"
                className="secondary"
                onClick={() => go(entryUrl + "&type=revalue", { scroll: "top" })}
              >
                {t("Revalue investment")}
              </button>
            )}
            {canReconcileAccount(account) && (
              <button type="button" className="secondary" onClick={() => onReconcile(account)}>
                <Scale size={14} />
                {t("Reconcile balance")}
              </button>
            )}
            {!account.isArchived && account.subtype === "RECEIVABLE" && account.origBalanceMinor > 0 && (
              <button type="button" className="secondary" onClick={() => onReimburse(account)}>
                <ArrowUpRight size={14} />
                {t("Receive reimbursement")}
              </button>
            )}
            <button type="button" className="secondary" onClick={() => onEdit(account)}>
              <SlidersHorizontal size={14} />
              {t("Account settings")}
            </button>
          </div>
        </div>
        <div className="balance-summary">
          <small>{t("Account balance")}</small>
          <strong className="account-total">
            <Amount minor={account.origBalanceMinor} currency={account.currency} />
          </strong>
          {account.currency !== baseCurrency && (
            <span>
              {t("Booked {value} equivalent", baseCurrency)} ·{" "}
              <Amount minor={account.baseBalanceMinor} currency={baseCurrency} />
            </span>
          )}
        </div>
      </section>
      <section className="panel activity account-history">
        <div className="section-heading">
          <h2>{t("Transactions")}</h2>
          <span className="sub">{t("All dates")}</span>
        </div>
        {state.error ? (
          <Alert>{state.error}</Alert>
        ) : state.loading || !state.data ? (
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
              <span />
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
                  <button
                    type="button"
                    onClick={() => setExpanded(open ? "" : entry.id)}
                    aria-expanded={open}
                  >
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
                      {entry.settlementStatus === "ESTIMATED" && (
                        <span className="estimated-pill">{t("Estimated")}</span>
                      )}
                      <Amount minor={entry.accountOrigAmount} currency={account.currency} signed />
                    </span>
                    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <SettlementRow entry={entry} done={done} />
                  {open && (
                    <div className="entry-expanded">
                      <PostingTable accounts={accounts} lines={entry.postings} />
                      <EntryActions entry={entry} accounts={accounts} done={done} />
                    </div>
                  )}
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
  accounts,
  close,
  done,
}: {
  account: Account;
  accounts: Account[];
  close: () => void;
  done: (deleted?: boolean) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const [name, setName] = useState(account.name);
  const [parentId, setParentId] = useState(account.parentId ?? "");
  const isInitialGlobal = account.cardTemplate === "GLOBAL_BASE" || account.cardTemplate === "GLOBAL_CNY";
  const [cardTemplate, setCardTemplate] = useState<"SINGLE" | "GLOBAL_BASE">(
    isInitialGlobal ? "GLOBAL_BASE" : "SINGLE",
  );
  const [markup, setMarkup] = useState((account.fxMarkupBps / 100).toFixed(2));
  const [includeInLiquid, setIncludeInLiquid] = useState(account.includeInLiquid);
  const [isArchived, setIsArchived] = useState(account.isArchived);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canToggleLiquid = ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(account.subtype);
  const canGlobalBase = account.currency === baseCurrency && canToggleLiquid && account.walletGroup === null;
  const isCategory = account.subtype === "OPERATING_EXPENSE" || account.subtype === "OPERATING_INCOME";
  const hasChildren = accounts.some((a) => a.parentId === account.id);
  const canPickParent = isCategory && !hasChildren;
  const parentCandidates = canPickParent
    ? accounts.filter((a) => !a.isArchived && a.subtype === account.subtype && !a.parentId && a.id !== account.id)
    : [];
  const isManaged = ["System accounts", "Fixed assets"].includes(roles[account.subtype]);
  const dirty =
    name.trim() !== account.name ||
    (canPickParent && parentId !== (account.parentId ?? "")) ||
    (canGlobalBase && cardTemplate !== (isInitialGlobal ? "GLOBAL_BASE" : "SINGLE")) ||
    (canToggleLiquid && includeInLiquid !== account.includeInLiquid) ||
    isArchived !== account.isArchived;

  return (
    <Modal title={t(isCategory ? "Category settings" : "Account settings")} close={close} preventBackdropClose={busy || dirty}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          setBusy(true);
          try {
            const parsedMarkupBps = Math.round(Number(markup) * 100);
            if (canGlobalBase && cardTemplate === "GLOBAL_BASE" && (!Number.isFinite(parsedMarkupBps) || parsedMarkupBps < 0)) {
              throw new Error("Enter a valid amount.");
            }
            await api(`accounts/${encodeURIComponent(account.id)}`, {
              method: "PATCH",
              body: {
                name: name.trim(),
                ...(canPickParent && parentId !== (account.parentId ?? "")
                  ? { parentId: parentId || null }
                  : {}),
                ...(canGlobalBase ? { cardTemplate } : {}),
                ...(canGlobalBase && cardTemplate === "GLOBAL_BASE"
                  ? { fxMarkupBps: parsedMarkupBps }
                  : {}),
                ...(canToggleLiquid && includeInLiquid !== account.includeInLiquid
                  ? { includeInLiquid }
                  : {}),
                ...(isArchived !== account.isArchived && { isArchived }),
              },
            });
            done(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert>{error}</Alert>}
        <label>
          {t(isCategory ? "Category name" : "Account name")}
          <input required pattern=".*\S.*" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {canPickParent && (
          <label>
            {t("Parent category")}
            <Select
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
        {canGlobalBase && (
          <label>
            {t("Card template")}
            <Select
              value={cardTemplate}
              onChange={(val) => setCardTemplate(val as "SINGLE" | "GLOBAL_BASE")}
              ariaLabel={t("Card template")}
              options={[
                { value: "SINGLE", label: t("Single currency") },
                { value: "GLOBAL_BASE", label: t("Global {value} card", baseCurrency) },
              ]}
            />
          </label>
        )}
        {canGlobalBase && cardTemplate === "GLOBAL_BASE" && (
          <label>
            {t("FX markup (%)")}
            <input
              type="number"
              inputMode="decimal"
              min="0"
              required
              step="0.01"
              value={markup}
              onChange={(e) => setMarkup(e.target.value)}
            />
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
        <label className="toggle-row">
          <input
            type="checkbox"
            disabled={isManaged}
            checked={isArchived}
            onChange={(e) => setIsArchived(e.target.checked)}
          />
          <span>{t("Archived")}</span>
        </label>
        <div className="form-actions modal-actions-split">
          {!isManaged ? (
            <button
              type="button"
              className={confirmDelete ? "danger-btn is-confirm" : "danger-btn"}
              disabled={busy}
              onClick={async () => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                setError("");
                setBusy(true);
                try {
                  await api(`accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
                  done(true);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                  setConfirmDelete(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t(
                confirmDelete
                  ? isCategory
                    ? "Confirm delete category"
                    : "Confirm delete account"
                  : isCategory
                    ? "Delete category"
                    : "Delete account",
              )}
            </button>
          ) : (
            <span />
          )}
          <div className="form-actions-right">
            <button type="button" className="secondary" onClick={close}>
              {t("Cancel")}
            </button>
            <button className="primary" disabled={busy}>
              {t("Save")}
            </button>
          </div>
        </div>
      </Form>
    </Modal>
  );
}

function ReconcileAccountModal({
  account,
  accounts,
  close,
  done,
}: {
  account: Account;
  accounts: Account[];
  close: () => void;
  done: (msg: Notice) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const isLiability = account.rootType === "LIABILITY";
  const currentShownMinor = isLiability ? -account.origBalanceMinor : account.origBalanceMinor;
  const step = currencyStep(account.currency);

  const expenseCats = accounts.filter(
    (a) => !a.isArchived && a.subtype === "OPERATING_EXPENSE" && !accounts.some((c) => !c.isArchived && c.parentId === a.id),
  );
  const incomeCats = accounts.filter(
    (a) => !a.isArchived && a.subtype === "OPERATING_INCOME" && !accounts.some((c) => !c.isArchived && c.parentId === a.id),
  );

  const [actualInput, setActualInput] = useState(() => decimalAmount(currentShownMinor, account.currency));
  const [reconcileDate, setReconcileDate] = useState(() => today());
  const [mode, setMode] = useState<"cashflow" | "opening">("cashflow");
  const [expenseCategoryId, setExpenseCategoryId] = useState(() => expenseCats[0]?.id ?? "");
  const [incomeCategoryId, setIncomeCategoryId] = useState(() => incomeCats[0]?.id ?? "");
  const [excludeFromBudget, setExcludeFromBudget] = useState(false);
  const [description, setDescription] = useState(() => t("Balance reconciliation: {value}", accountName(account)));
  const [fxRate, setFxRate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  let parsedActualMinor: number | null = null;
  try {
    if (actualInput.trim() !== "") parsedActualMinor = minorUnits(actualInput.trim(), account.currency);
  } catch {
    parsedActualMinor = null;
  }

  // targetSignedMinor is the desired signed ledger balance (negative for debt on liabilities).
  const targetSignedMinor =
    parsedActualMinor === null ? null : isLiability ? -parsedActualMinor : parsedActualMinor;
  const diffMinor = targetSignedMinor === null ? null : targetSignedMinor - account.origBalanceMinor;

  return (
    <Modal title={t("Reconcile balance")} close={close} preventBackdropClose={busy} preventBackClose={busy}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (diffMinor === null) {
            setError(t("Enter a valid amount."));
            return;
          }
          if (diffMinor === 0) {
            setError(t("Balance already matches — no adjustment needed."));
            return;
          }
          setBusy(true);
          setError("");
          try {
            const parsedRate = fxRate.trim() ? Number(fxRate.trim()) : undefined;
            if (parsedRate !== undefined && (!Number.isFinite(parsedRate) || parsedRate <= 0)) {
              throw new Error(t("Enter a valid positive exchange rate."));
            }
            const desc = description.trim() || t("Balance reconciliation: {value}", accountName(account));
            if (mode === "opening") {
              await api("intents", {
                type: "OPENING",
                kind: "ACCOUNT",
                entryDate: reconcileDate,
                description: desc,
                accountId: account.id,
                amountMinor: isLiability ? -diffMinor : diffMinor,
                ...(parsedRate !== undefined && { fxRate: parsedRate }),
              });
            } else if (diffMinor < 0) {
              if (!expenseCategoryId) throw new Error(t("Choose a category for this entry."));
              await api("intents", {
                type: "EXPENSE",
                entryDate: reconcileDate,
                description: desc,
                paymentAccountId: account.id,
                expenseAccountId: expenseCategoryId,
                amountMinor: -diffMinor,
                ...(excludeFromBudget && { excludeFromBudget: true }),
                ...(parsedRate !== undefined && { fxRate: parsedRate }),
              });
            } else {
              if (!incomeCategoryId) throw new Error(t("Choose a category for this entry."));
              await api("intents", {
                type: "INCOME",
                entryDate: reconcileDate,
                description: desc,
                receiptAccountId: account.id,
                incomeAccountId: incomeCategoryId,
                amountMinor: diffMinor,
                ...(parsedRate !== undefined && { fxRate: parsedRate }),
              });
            }
            done("Balance reconciled.");
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="reconcile-summary-box">
          <div>
            <span>{t(isLiability ? "Current booked debt" : "Current booked balance")}</span>
            <strong>
              <Amount minor={currentShownMinor} currency={account.currency} />
            </strong>
          </div>
          {diffMinor !== null && (
            <div>
              <span>{t("Adjustment delta")}</span>
              <strong className={diffMinor > 0 ? "positive" : diffMinor < 0 ? "negative" : undefined}>
                {diffMinor === 0 ? (
                  t("Matched")
                ) : (
                  <Amount minor={diffMinor} currency={account.currency} signed />
                )}
              </strong>
            </div>
          )}
        </div>

        <div className="form-grid">
          <label>
            {t(isLiability ? "Actual debt ({value})" : "Actual balance ({value})", account.currency)}
            <input
              autoFocus
              required
              type="number"
              inputMode="decimal"
              step={step}
              value={actualInput}
              onChange={(e) => setActualInput(e.target.value)}
            />
          </label>
          <label>
            {t("Date")}
            <input
              required
              type="date"
              value={reconcileDate}
              onChange={(e) => setReconcileDate(e.target.value)}
            />
          </label>
        </div>

        {isLiability && (
          <p className="field-hint">
            {t("Enter positive amount for amount owed (e.g. 3200 for ¥3,200 owed), or negative for credit overpayment.")}
          </p>
        )}

        <div className="reconcile-mode-tabs" role="radiogroup" aria-label={t("Adjustment method")}>
          <button
            type="button"
            className="filter-pill"
            aria-pressed={mode === "cashflow"}
            onClick={() => setMode("cashflow")}
          >
            {t("Book as expense / income (Monthly check-in)")}
          </button>
          <button
            type="button"
            className="filter-pill"
            aria-pressed={mode === "opening"}
            onClick={() => setMode("opening")}
          >
            {t("Adjust equity directly (Don't count as spending)")}
          </button>
        </div>

        {mode === "cashflow" && diffMinor !== null && diffMinor < 0 && (
          <>
            <label>
              {t("Expense category for missing outflow")}
              <Select
                value={expenseCategoryId}
                onChange={setExpenseCategoryId}
                options={expenseCats.map((c) => ({ value: c.id, label: accountName(c) }))}
              />
            </label>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={excludeFromBudget}
                onChange={(e) => setExcludeFromBudget(e.target.checked)}
              />
              <span>{t("Exclude from daily budget (one-off / extraordinary)")}</span>
            </label>
          </>
        )}

        {mode === "cashflow" && diffMinor !== null && diffMinor > 0 && (
          <label>
            {t("Income category for extra inflow")}
            <Select
              value={incomeCategoryId}
              onChange={setIncomeCategoryId}
              options={incomeCats.map((c) => ({ value: c.id, label: accountName(c) }))}
            />
          </label>
        )}

        {account.currency !== baseCurrency && (
          <label>
            {t("Exchange rate ({value})", `${account.currency} → ${baseCurrency}`)}
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder={t("Automatic")}
              value={fxRate}
              onChange={(e) => setFxRate(e.target.value)}
            />
          </label>
        )}

        <label>
          {t("Description")}
          <input required value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        {error && <Alert>{error}</Alert>}

        <div className="form-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || diffMinor === null || diffMinor === 0}
          >
            {busy ? t("Saving…") : t("Confirm reconciliation")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

function ReimburseAccountModal({
  account,
  accounts,
  close,
  done,
}: {
  account: Account;
  accounts: Account[];
  close: () => void;
  done: (msg: Notice) => void;
}) {
  const { t, accountName } = useI18n();
  const targets = accounts.filter(
    (a) => !a.isArchived && a.id !== account.id && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(a.subtype),
  );
  const [toAccountId, setToAccountId] = useState(
    () => targets.find((a) => a.currency === account.currency)?.id ?? targets[0]?.id ?? "",
  );
  const [amount, setAmount] = useState(() => decimalAmount(Math.max(0, account.origBalanceMinor), account.currency));
  const [entryDate, setEntryDate] = useState(() => today());
  const [description, setDescription] = useState(() => t("Reimbursement received: {value}", accountName(account)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const step = currencyStep(account.currency);

  return (
    <Modal title={t("Receive reimbursement")} close={close} preventBackdropClose={busy} preventBackClose={busy}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!toAccountId) {
            setError(t("Choose the accounts for this entry."));
            return;
          }
          setBusy(true);
          setError("");
          try {
            const minor = minorUnits(amount.trim(), account.currency);
            if (minor <= 0) throw new Error(t("Amount must be greater than 0"));
            await api("intents", {
              type: "TRANSFER",
              entryDate,
              description: description.trim() || t("Reimbursement received"),
              fromAccountId: account.id,
              toAccountId,
              amountMinor: minor,
            });
            done("Reimbursement recorded.");
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="sub">
          {t("Transfers reimbursed funds back to your bank or wallet without distorting monthly income.")}
        </p>
        <div className="form-grid">
          <label>
            {t("Amount ({value})", account.currency)}
            <input
              autoFocus
              required
              type="number"
              inputMode="decimal"
              step={step}
              min={step}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            {t("Date")}
            <input required type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
          </label>
        </div>
        <label>
          {t("Received into")}
          <Select
            value={toAccountId}
            onChange={setToAccountId}
            options={targets.map((a) => ({
              value: a.id,
              label: accountName(a),
              meta: a.currency,
            }))}
          />
        </label>
        <label>
          {t("Description")}
          <input required value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? t("Saving…") : t("Confirm reimbursement")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}
