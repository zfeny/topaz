import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { DB } from "../db";
import {
  fixedAssets,
  journalEntries,
  postings,
  savingsGoalEvents,
  savingsGoals,
  type SavingsGoal,
  type SavingsGoalEvent,
} from "../db/schema";
import { previewAssetValuation } from "./depreciation";
import { exact, integer, monthNumber, monthText, NotFound, requireThat, validDate } from "./domain";
import { getBalanceSheet } from "./reports";

export type GoalSourceAsset = {
  id: string;
  name: string;
  status: string;
  purchaseDate: string;
  purchasePriceMinor: number;
  salvageValueMinor: number;
  usefulLifeMonths: number;
  accumulatedDepreciationMinor: number;
  currentNetValueMinor: number;
  estimatedReplacementMonth: string;
  disposedDate: string | null;
  disposedProceedsMinor: number | null;
};

export type GoalView = SavingsGoal & {
  allocatedMinor: number;
  remainingMinor: number;
  progressRatio: number;
  isReady: boolean;
  suggestedMonthlyMinor: number | null;
  sourceAsset: GoalSourceAsset | null;
  fulfilledAsset: { id: string; name: string } | null;
  events: SavingsGoalEvent[];
  eventCount: number;
};

export type GoalsOverview = {
  asOfDate: string;
  summary: {
    liquidNetWorthMinor: number;
    totalReservedMinor: number;
    freeLiquidMinor: number;
    overAllocatedMinor: number;
    activeCount: number;
    readyCount: number;
    fulfilledCount: number;
  };
  goals: GoalView[];
};

export type CreateGoalInput = {
  name: string;
  kind: "ASSET_PURCHASE" | "EXPENSE";
  targetMinor: number;
  targetDate?: string | null;
  sourceAssetId?: string | null;
  notes?: string;
  initialAllocationMinor?: number;
  initialAllocationDate?: string;
  initialAllocationNote?: string;
};

export type UpdateGoalInput = {
  name?: string;
  kind?: "ASSET_PURCHASE" | "EXPENSE";
  targetMinor?: number;
  targetDate?: string | null;
  sourceAssetId?: string | null;
  notes?: string;
  status?: "ACTIVE" | "CANCELLED";
};

export type AddGoalEventInput = {
  eventDate: string;
  deltaMinor: number;
  note?: string;
  linkedEntryId?: string | null;
};

export type FulfillGoalInput = {
  fulfilledDate: string;
  entryId?: string | null;
  assetId?: string | null;
};

function sumMinor(values: number[]): number {
  return exact(values.reduce((acc, n) => acc + BigInt(integer(n)), 0n));
}

function monthsBetween(fromDate: string, toDate: string): number {
  const fromM = monthNumber(fromDate.slice(0, 7));
  const toM = monthNumber(toDate.slice(0, 7));
  return Math.max(0, toM - fromM);
}

function estimatedReplacementMonth(purchaseDate: string, usefulLifeMonths: number): string {
  const start = monthNumber(purchaseDate.slice(0, 7));
  return monthText(start + Math.max(1, usefulLifeMonths) - 1);
}

export function getActiveReservedMinor(db: DB): number {
  const row = db
    .select({
      total: sql<number>`coalesce(sum(${savingsGoalEvents.deltaMinor}), 0)`,
    })
    .from(savingsGoalEvents)
    .innerJoin(savingsGoals, eq(savingsGoalEvents.goalId, savingsGoals.id))
    .where(eq(savingsGoals.status, "ACTIVE"))
    .get();
  return Math.max(0, integer(row?.total ?? 0));
}

function buildGoalViews(
  tx: DB,
  goals: SavingsGoal[],
  asOf: string,
): GoalView[] {
  if (goals.length === 0) return [];
  const goalIds = goals.map((g) => g.id);
  const allEvents = tx
    .select()
    .from(savingsGoalEvents)
    .where(inArray(savingsGoalEvents.goalId, goalIds))
    .orderBy(desc(savingsGoalEvents.eventDate), desc(savingsGoalEvents.createdAt), desc(savingsGoalEvents.id))
    .all();

  const eventsByGoal = new Map<string, SavingsGoalEvent[]>();
  for (const ev of allEvents) {
    const list = eventsByGoal.get(ev.goalId);
    if (list) list.push(ev);
    else eventsByGoal.set(ev.goalId, [ev]);
  }

  const assetIds = new Set<string>();
  for (const g of goals) {
    if (g.sourceAssetId) assetIds.add(g.sourceAssetId);
    if (g.fulfilledAssetId) assetIds.add(g.fulfilledAssetId);
  }
  const assetRows =
    assetIds.size > 0
      ? tx.select().from(fixedAssets).where(inArray(fixedAssets.id, [...assetIds])).all()
      : [];
  const assetMap = new Map(assetRows.map((a) => [a.id, a]));
  const deprAccountIds = assetRows.map((a) => a.deprAccountId);
  const deprSums =
    deprAccountIds.length > 0
      ? tx
          .select({
            accountId: postings.accountId,
            amount: sql<number>`coalesce(sum(${postings.baseAmount}), 0)`,
          })
          .from(postings)
          .innerJoin(journalEntries, eq(journalEntries.id, postings.entryId))
          .where(and(inArray(postings.accountId, deprAccountIds), lte(journalEntries.entryDate, asOf)))
          .groupBy(postings.accountId)
          .all()
      : [];
  const deprMap = new Map(deprSums.map((r) => [r.accountId, integer(r.amount)]));

  return goals.map((goal) => {
    const events = eventsByGoal.get(goal.id) ?? [];
    const allocatedMinor = sumMinor(events.map((e) => e.deltaMinor));
    const remainingMinor = Math.max(0, goal.targetMinor - allocatedMinor);
    const progressRatio = goal.targetMinor > 0 ? allocatedMinor / goal.targetMinor : 0;
    const isReady = goal.status === "ACTIVE" && allocatedMinor >= goal.targetMinor;

    let suggestedMonthlyMinor: number | null = null;
    if (goal.status === "ACTIVE" && goal.targetDate && remainingMinor > 0) {
      const monthsLeft = Math.max(1, monthsBetween(asOf, goal.targetDate));
      suggestedMonthlyMinor = Math.ceil(remainingMinor / monthsLeft);
    }

    let sourceAsset: GoalSourceAsset | null = null;
    if (goal.sourceAssetId) {
      const a = assetMap.get(goal.sourceAssetId);
      if (a) {
        const contra = deprMap.get(a.deprAccountId) ?? 0;
        const val = previewAssetValuation(a, contra, asOf);
        sourceAsset = {
          id: a.id,
          name: a.name,
          status: a.status,
          purchaseDate: a.purchaseDate,
          purchasePriceMinor: a.purchasePriceMinor,
          salvageValueMinor: a.salvageValueMinor,
          usefulLifeMonths: a.usefulLifeMonths,
          accumulatedDepreciationMinor: val.accumulatedDepreciation,
          currentNetValueMinor: val.currentNetValue,
          estimatedReplacementMonth: estimatedReplacementMonth(a.purchaseDate, a.usefulLifeMonths),
          disposedDate: a.disposedDate,
          disposedProceedsMinor: a.disposedProceedsMinor,
        };
      }
    }

    const fulfilledAssetRow = goal.fulfilledAssetId ? assetMap.get(goal.fulfilledAssetId) : undefined;
    const fulfilledAsset = fulfilledAssetRow ? { id: fulfilledAssetRow.id, name: fulfilledAssetRow.name } : null;

    return {
      ...goal,
      allocatedMinor,
      remainingMinor,
      progressRatio,
      isReady,
      suggestedMonthlyMinor,
      sourceAsset,
      fulfilledAsset,
      events,
      eventCount: events.length,
    };
  });
}

export function listGoals(db: DB, asOfDate: string): GoalsOverview {
  const asOf = validDate(asOfDate);
  return db.transaction((tx) => {
    const sheet = getBalanceSheet(tx, asOf);
    const rows = tx
      .select()
      .from(savingsGoals)
      .orderBy(desc(savingsGoals.createdAt), savingsGoals.name)
      .all();

    const views = buildGoalViews(tx, rows, asOf);
    const statusOrder: Record<SavingsGoal["status"], number> = {
      ACTIVE: 0,
      FULFILLED: 1,
      CANCELLED: 2,
    };
    views.sort((a, b) => {
      const s = statusOrder[a.status] - statusOrder[b.status];
      if (s !== 0) return s;
      if (a.targetDate && b.targetDate && a.targetDate !== b.targetDate) {
        return a.targetDate < b.targetDate ? -1 : 1;
      }
      if (a.targetDate && !b.targetDate) return -1;
      if (!a.targetDate && b.targetDate) return 1;
      return a.name.localeCompare(b.name);
    });

    const activeViews = views.filter((g) => g.status === "ACTIVE");
    const totalReservedMinor = sumMinor(activeViews.map((g) => g.allocatedMinor));
    const liquidNetWorthMinor = sheet.liquidNetWorth;
    const freeLiquidMinor = liquidNetWorthMinor - totalReservedMinor;
    const overAllocatedMinor = freeLiquidMinor < 0 ? -freeLiquidMinor : 0;

    return {
      asOfDate: asOf,
      summary: {
        liquidNetWorthMinor,
        totalReservedMinor,
        freeLiquidMinor,
        overAllocatedMinor,
        activeCount: activeViews.length,
        readyCount: activeViews.filter((g) => g.isReady).length,
        fulfilledCount: views.filter((g) => g.status === "FULFILLED").length,
      },
      goals: views,
    };
  });
}

export function getGoal(db: DB, id: string, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  return db.transaction((tx) => {
    const row = tx.select().from(savingsGoals).where(eq(savingsGoals.id, id)).get();
    if (!row) throw new NotFound("Savings goal does not exist");
    return buildGoalViews(tx, [row], asOf)[0]!;
  });
}

export function createGoal(db: DB, input: CreateGoalInput, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  const name = input.name.trim();
  requireThat(name.length > 0, "Goal name is required");
  const targetMinor = integer(input.targetMinor);
  requireThat(targetMinor > 0, "Target amount must be greater than zero");
  const targetDate = input.targetDate ? validDate(input.targetDate) : null;
  const initialMinor = input.initialAllocationMinor ? integer(input.initialAllocationMinor) : 0;
  requireThat(initialMinor >= 0, "Initial allocation cannot be negative");
  const initialDate = input.initialAllocationDate ? validDate(input.initialAllocationDate) : asOf;

  return db.transaction(
    (tx) => {
      if (input.sourceAssetId) {
        const asset = tx
          .select({ id: fixedAssets.id })
          .from(fixedAssets)
          .where(eq(fixedAssets.id, input.sourceAssetId))
          .get();
        if (!asset) throw new NotFound("Linked fixed asset does not exist");
      }

      const goal = tx
        .insert(savingsGoals)
        .values({
          name,
          kind: input.kind,
          targetMinor,
          targetDate,
          sourceAssetId: input.sourceAssetId ?? null,
          notes: (input.notes ?? "").trim(),
        })
        .returning()
        .get();

      if (initialMinor > 0) {
        tx.insert(savingsGoalEvents)
          .values({
            goalId: goal.id,
            eventDate: initialDate,
            deltaMinor: initialMinor,
            note: (input.initialAllocationNote ?? "").trim() || "Initial allocation",
          })
          .run();
      }

      return buildGoalViews(tx, [goal], asOf)[0]!;
    },
    { behavior: "immediate" },
  );
}

export function updateGoal(db: DB, id: string, patch: UpdateGoalInput, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  return db.transaction(
    (tx) => {
      const existing = tx.select().from(savingsGoals).where(eq(savingsGoals.id, id)).get();
      if (!existing) throw new NotFound("Savings goal does not exist");

      const updates: Partial<typeof savingsGoals.$inferInsert> = {};
      if (patch.name !== undefined) {
        const trimmed = patch.name.trim();
        requireThat(trimmed.length > 0, "Goal name is required");
        updates.name = trimmed;
      }
      if (patch.kind !== undefined) updates.kind = patch.kind;
      if (patch.targetMinor !== undefined) {
        const target = integer(patch.targetMinor);
        requireThat(target > 0, "Target amount must be greater than zero");
        updates.targetMinor = target;
      }
      if (patch.targetDate !== undefined) {
        updates.targetDate = patch.targetDate ? validDate(patch.targetDate) : null;
      }
      if (patch.sourceAssetId !== undefined) {
        if (patch.sourceAssetId) {
          const asset = tx
            .select({ id: fixedAssets.id })
            .from(fixedAssets)
            .where(eq(fixedAssets.id, patch.sourceAssetId))
            .get();
          if (!asset) throw new NotFound("Linked fixed asset does not exist");
        }
        updates.sourceAssetId = patch.sourceAssetId ?? null;
      }
      if (patch.notes !== undefined) updates.notes = patch.notes.trim();
      if (patch.status !== undefined) {
        updates.status = patch.status;
        if (patch.status === "ACTIVE" && existing.status === "FULFILLED") {
          updates.fulfilledDate = null;
          updates.fulfilledEntryId = null;
          updates.fulfilledAssetId = null;
        }
      }

      requireThat(Object.keys(updates).length > 0, "Provide at least one goal field to update");
      const updated = tx
        .update(savingsGoals)
        .set(updates)
        .where(eq(savingsGoals.id, id))
        .returning()
        .get();

      return buildGoalViews(tx, [updated], asOf)[0]!;
    },
    { behavior: "immediate" },
  );
}

export function deleteGoal(db: DB, id: string): void {
  db.transaction(
    (tx) => {
      const existing = tx.select({ id: savingsGoals.id }).from(savingsGoals).where(eq(savingsGoals.id, id)).get();
      if (!existing) throw new NotFound("Savings goal does not exist");
      tx.delete(savingsGoals).where(eq(savingsGoals.id, id)).run();
    },
    { behavior: "immediate" },
  );
}

export function addGoalEvent(db: DB, goalId: string, input: AddGoalEventInput, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  const eventDate = validDate(input.eventDate);
  const deltaMinor = integer(input.deltaMinor);
  requireThat(deltaMinor !== 0, "Allocation amount must be non-zero");

  return db.transaction(
    (tx) => {
      const goal = tx.select().from(savingsGoals).where(eq(savingsGoals.id, goalId)).get();
      if (!goal) throw new NotFound("Savings goal does not exist");
      requireThat(goal.status === "ACTIVE", "Only active savings goals can be adjusted");

      if (input.linkedEntryId) {
        const entry = tx
          .select({ id: journalEntries.id })
          .from(journalEntries)
          .where(eq(journalEntries.id, input.linkedEntryId))
          .get();
        if (!entry) throw new NotFound("Linked journal entry does not exist");
      }

      const currentRow = tx
        .select({ total: sql<number>`coalesce(sum(${savingsGoalEvents.deltaMinor}), 0)` })
        .from(savingsGoalEvents)
        .where(eq(savingsGoalEvents.goalId, goalId))
        .get();
      const current = integer(currentRow?.total ?? 0);
      requireThat(current + deltaMinor >= 0, "Withdrawal exceeds allocated goal balance");

      tx.insert(savingsGoalEvents)
        .values({
          goalId,
          eventDate,
          deltaMinor,
          note: (input.note ?? "").trim(),
          linkedEntryId: input.linkedEntryId ?? null,
        })
        .run();

      return buildGoalViews(tx, [goal], asOf)[0]!;
    },
    { behavior: "immediate" },
  );
}

export function deleteGoalEvent(db: DB, goalId: string, eventId: string, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  return db.transaction(
    (tx) => {
      const goal = tx.select().from(savingsGoals).where(eq(savingsGoals.id, goalId)).get();
      if (!goal) throw new NotFound("Savings goal does not exist");
      requireThat(goal.status === "ACTIVE", "Only active savings goals can be edited");

      const event = tx
        .select()
        .from(savingsGoalEvents)
        .where(and(eq(savingsGoalEvents.id, eventId), eq(savingsGoalEvents.goalId, goalId)))
        .get();
      if (!event) throw new NotFound("Goal allocation event does not exist");

      const currentRow = tx
        .select({ total: sql<number>`coalesce(sum(${savingsGoalEvents.deltaMinor}), 0)` })
        .from(savingsGoalEvents)
        .where(eq(savingsGoalEvents.goalId, goalId))
        .get();
      const current = integer(currentRow?.total ?? 0);
      requireThat(current - event.deltaMinor >= 0, "Removing this record would make the goal balance negative");

      tx.delete(savingsGoalEvents).where(eq(savingsGoalEvents.id, eventId)).run();
      return buildGoalViews(tx, [goal], asOf)[0]!;
    },
    { behavior: "immediate" },
  );
}

export function fulfillGoal(db: DB, goalId: string, input: FulfillGoalInput, asOfDate: string): GoalView {
  const asOf = validDate(asOfDate);
  const fulfilledDate = validDate(input.fulfilledDate);

  return db.transaction(
    (tx) => {
      const goal = tx.select().from(savingsGoals).where(eq(savingsGoals.id, goalId)).get();
      if (!goal) throw new NotFound("Savings goal does not exist");
      requireThat(goal.status === "ACTIVE", "Goal is not active");

      if (input.entryId) {
        const entry = tx
          .select({ id: journalEntries.id })
          .from(journalEntries)
          .where(eq(journalEntries.id, input.entryId))
          .get();
        if (!entry) throw new NotFound("Linked journal entry does not exist");
      }
      if (input.assetId) {
        const asset = tx
          .select({ id: fixedAssets.id })
          .from(fixedAssets)
          .where(eq(fixedAssets.id, input.assetId))
          .get();
        if (!asset) throw new NotFound("Linked fixed asset does not exist");
      }

      const updated = tx
        .update(savingsGoals)
        .set({
          status: "FULFILLED",
          fulfilledDate,
          fulfilledEntryId: input.entryId ?? null,
          fulfilledAssetId: input.assetId ?? null,
        })
        .where(eq(savingsGoals.id, goalId))
        .returning()
        .get();

      return buildGoalViews(tx, [updated], asOf)[0]!;
    },
    { behavior: "immediate" },
  );
}
