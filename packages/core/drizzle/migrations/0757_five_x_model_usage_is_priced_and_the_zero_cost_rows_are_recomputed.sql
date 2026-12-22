-- ISS-2067 — backfill usage_records.estimated_cost for the 5.x models usage-pricing.ts did not price
-- (the same class as 0108's fable gap): lookupPricing matched by substring, so claude-opus-5-5,
-- claude-opus-5, claude-sonnet-5-5, claude-sonnet-5, claude-haiku-5-5 and claude-mythos-5-2 matched
-- nothing and recorded 0 wherever the CLI's own total_cost_usd was absent, and on every api-source row.
-- (claude-fable-5-2 matched the $10/$50 claude-fable-5 prefix: a non-zero row at the 5.1 price stays.)
-- Prices: the claude-api skill's Current Models table; cache write = 1.25x input (the table has none).
-- Only rows whose estimated_cost is 0 are touched, so a cost the CLI reported is never overwritten,
-- and a re-run recomputes the same values. claude-opus-5-6 / claude-sonnet-5-6 have no table row and
-- stay 0, reported as unpriced by name by the session cost read.

-- claude-opus-5-5 -> $4/$20, cache read $0.2, cache write $5
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 4 + output_tokens * 20 +
       cache_read_tokens * 0.2 + cache_creation_tokens * 5) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-opus-5-5';--> statement-breakpoint

-- claude-opus-5 -> $5/$25, cache read $0.5, cache write $6.25
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 5 + output_tokens * 25 +
       cache_read_tokens * 0.5 + cache_creation_tokens * 6.25) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-opus-5($|[^-0-9]|-[0-9]{3,}|-[^0-9])';--> statement-breakpoint

-- claude-sonnet-5-5 -> $2/$10, cache read $0.1, cache write $2.5
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 2 + output_tokens * 10 +
       cache_read_tokens * 0.1 + cache_creation_tokens * 2.5) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-sonnet-5-5';--> statement-breakpoint

-- claude-sonnet-5 -> $2/$10, cache read $0.2, cache write $2.5
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 2 + output_tokens * 10 +
       cache_read_tokens * 0.2 + cache_creation_tokens * 2.5) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-sonnet-5($|[^-0-9]|-[0-9]{3,}|-[^0-9])';--> statement-breakpoint

-- claude-haiku-5-5 -> $0.1/$0.5, cache read $0.01, cache write $0.125
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 0.1 + output_tokens * 0.5 +
       cache_read_tokens * 0.01 + cache_creation_tokens * 0.125) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-haiku-5-5';--> statement-breakpoint

-- claude-fable-5-2 / claude-mythos-5-2 -> $8/$40, cache read $0.2, cache write $10
UPDATE usage_records
SET estimated_cost = round((
      (input_tokens * 8 + output_tokens * 40 +
       cache_read_tokens * 0.2 + cache_creation_tokens * 10) / 1000000.0
    )::numeric, 5)
WHERE estimated_cost = 0 AND model ~* 'claude-(fable|mythos)-5-2';
