-- Earlier settlements stored the card's effective foreign rate on both CNY legs.
UPDATE journal_entries
SET source_intent_json = json_set(source_intent_json, '$.actualBaseAmountMinor', (
  SELECT base_amount FROM postings
  WHERE entry_id = journal_entries.id AND base_amount > 0
))
WHERE settlement_status = 'SETTLED' AND spent_currency IS NOT NULL
  AND intent_type IN ('EXPENSE', 'ASSET_BUY');
--> statement-breakpoint
UPDATE postings SET fx_rate = 1
WHERE orig_currency = 'CNY' AND fx_rate <> 1 AND entry_id IN (
  SELECT id FROM journal_entries WHERE settlement_status = 'SETTLED' AND spent_currency IS NOT NULL
);
