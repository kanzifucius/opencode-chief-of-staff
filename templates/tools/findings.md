Record whether review findings were confirmed. Findings are pending once both review axes finish. Read the axis reports first.
- Pass `confirmed` with a citation (file:line plus the standard name, or the AC sentence), `not-reproduced`, or `none` when both axes had nothing to repair. Optional `axis`: standards or spec.
- To resolve issues pass `resolution` (fixed, or exception with a reason) with `findingId`, `findingIds`, or `severity` for every open finding of that severity.
- A refusal on open findings lists each id, its axis and the exact call.
