---
family: sd_checks
implementation:
- forensic_metascience_ai_toolkit.tools.sd_checks
tools:
  check_sd_range:
    evidence: absolute
    consumes_table_cells: true
    purpose: Checks a reported SD against the hard ceiling implied by the variable's range.
    assumptions:
    - 'min_val and max_val must be the variable''s TRUE attainable bounds. Say which via `bound_source`: an assumed range caps the verdict at `highly_suspicious`, and only a range the paper STATES (or one that is logically necessary, e.g. a percentage) can reach `impossible`.'
    - Pass decimals_sd; without it the precision is inferred from the literal, which errs wide but is a guess.
    - With n unknown the ceiling is the weakest over all n (range/sqrt(2), attained at n = 2); supplying n tightens it.
    - A negative SD is bound-free and impossible whatever else is unknown.
  check_sd_min_max:
    evidence: absolute
    consumes_table_cells: true
    purpose: Checks a summary-statistics row (mean, SD, min, max, N) for an SD below the floor that the two printed extremes force, or above the mean-aware ceiling.
    assumptions:
    - 'The floor needs min_val and max_val to be values that OCCUR in the sample (`extremes_source: observed`, a Min/Max column). Scale end points or an assumed range enable only the ceiling.'
    - 'The floor falls as n grows, so a stated N that is an upper bound (missing values) is conservative; an assumed n caps a floor violation at `highly_suspicious`.'
    - Unweighted statistics only. With sampling weights an extreme observation can carry almost no weight and the floor vanishes.
    - The mean is taken anywhere in its rounding interval and the SD at its most favourable end; pass decimals and decimals_sd as printed.
    - Observations are not assumed to be integers, so the floor is never tighter than the arithmetic forces.
  grimmer_check:
    evidence: absolute
    consumes_table_cells: true
    purpose: Tests whether an SD is reachable for integer data with the reported mean and n.
    assumptions:
    - Both GRANULARITY modes (mean and SD) cap at `suspicious` unless `discreteness_source` is stated or logically necessary -- they are bound-free, not premise-free.
    - Observations must be integer-valued; ordinary continuous values otherwise read as `impossible`.
    - Printed precision must be supplied or inferred correctly -- a wrong assumed precision accuses.
    - Only integer and parity failures license `impossible`; range-dependent failures on assumed bounds cap at `suspicious`.
    - Both the sample and population SD conventions are tried; a population-only match caps at `suspicious`.
---
# `sd_checks` tools

The frontmatter holds each tool's integrity card: its evidence class, purpose and assumptions (`registry.TOOL_INTEGRITY`). Each block below is the tool's MCP description, the text the model is shown, exactly as sent. Parameters and guards are in `spec.py`.

## check_sd_range

<!-- description:check_sd_range -->
Check if SD is plausible given the data range. SD cannot exceed half the range. Parameters: sd, min_val, max_val, n (optional), decimals_sd (optional), bound_source (optional: 'stated' | 'logically_necessary' | 'assumed', default 'assumed'). The whole ceiling is derived from [min_val, max_val], so a range the paper never stated cannot license `impossible` -- it caps at highly_suspicious. PASS `decimals_sd`. The ceiling is a HARD mathematical bound, so the only slack a reported SD legitimately gets is its own rounding: an SD printed 3.5 asserts [3.45, 3.55), and only the bottom of that has to clear the ceiling. Without it the check uses a flat 1% margin -- 0.035 for an SD of 3.5, 0.35 for an SD of 35 -- a guess that scales with the wrong thing.
<!-- /description:check_sd_range -->

## check_sd_min_max

<!-- description:check_sd_min_max -->
Check a summary-statistics row that prints Mean, SD, Min, Max (and N) for an SD that is too SMALL or too LARGE. FLOOR: if the printed min and max are values that occur in the sample, one observation sits at each, and those two alone force SD >= sqrt([(min-mean)^2 + (max-mean)^2 + (2*mean-min-max)^2/(n-2)] / n). Example: mean 18.26, SD 250.76, min 0, max 38771, N 11536 has a floor of 360.8 -- impossible -- and would need N >= 23,884. CEILING: SD^2 <= (max-mean)(mean-min)*n/(n-1) for any data inside [min, max]. Parameters: mean, sd, min_val, max_val, n, decimals, decimals_sd, extremes_source ('observed' only when the paper prints the SAMPLE min and max, e.g. a Min/Max column; 'stated' for a scale or stated range; 'logically_necessary'; 'assumed'), n_source ('stated' | 'assumed'). Only 'observed' extremes enable the floor; with n omitted the result reports n_needed and no verdict. Do NOT use for weighted statistics. Pass decimals and decimals_sd as printed.
<!-- /description:check_sd_min_max -->

## grimmer_check

<!-- description:grimmer_check -->
GRIMMER test: check whether a standard deviation is mathematically possible for INTEGER data. You MUST pass data_type ('integer'|'likert'|'count' when the observations are whole numbers, 'continuous'|'proportion' when they are not) -- otherwise GRIMMER reports ordinary clinical values as impossible (e.g. systolic BP 128.43 +/- 15.21). ALSO pass decimals/decimals_sd as the values were PRINTED: a mean shown as '1.7' is 1 decimal, and assuming 2 shrinks its rounding interval tenfold and manufactures impossibilities. Parameters: mean, sd, n, scale_min, scale_max, decimals, decimals_sd, data_type
<!-- /description:grimmer_check -->

## Guidance

The tools agent's procedure for these tools (its step 3, assembled into `tool_expert.md` in the order the numbers give). Sent to the model as part of the system prompt; edit it here.

<!-- guidance:03 -->
   - `grimmer_check` — SDs from integer data.
   - `check_sd_min_max` — EVERY summary-statistics row that prints Mean, SD,
     Min and Max: an SD below the floor the two extremes force is impossible
     at any sample size the paper reports. Any N, any data type.
<!-- /guidance:03 -->
