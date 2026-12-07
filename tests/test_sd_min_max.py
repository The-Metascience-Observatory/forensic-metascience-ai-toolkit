"""`check_sd_min_max`: the SD floor that a printed Min and Max force, and the
mean-aware (Bhatia-Davis) ceiling.

The case that motivated it (2026-12-06): TWI (JPE 2022) Table A15, "Value of
contracts", prints mean 18.26, SD 250.76, min 0, max 38,771 for N = 11,536.
One observation at 38,771 alone puts the SD at 360.8 or more, and the row
would need N >= 23,884. No other tool caught it: `check_sd_range` bounds the
SD only from above, and SPRITE searches integer scales.
"""
import math
import random
import statistics as st

import pytest

from forensic_metascience_ai_toolkit.tools.sd_checks import check_sd_min_max

TWI = dict(mean=18.26, sd=250.76, min_val=0, max_val=38771, n=11536,
           decimals=2, decimals_sd=2)


class TestFloor:
    def test_twi_value_of_contracts_is_impossible(self):
        r = check_sd_min_max(**TWI, extremes_source="observed", n_source="stated")
        assert r["severity"] == "impossible"
        assert r["sd_floor"] == pytest.approx(360.82, abs=0.01)
        assert r["n_needed"] == 23884

    def test_floor_formula_matches_a_brute_force_minimum(self):
        # n = 5, extremes 0 and 10, mean 3: the floor puts 0, 10 and three
        # values of 5/3; nothing in [0, 10] with that mean does better.
        r = check_sd_min_max(3, 0.0, 0, 10, 5, decimals=6, decimals_sd=6,
                             extremes_source="observed", n_source="stated")
        x = [0, 10, 5 / 3, 5 / 3, 5 / 3]
        # The mean may sit anywhere in its 6-dp rounding window.
        assert r["sd_floor"] == pytest.approx(st.pstdev(x), rel=1e-6)

    def test_assumed_n_caps_the_floor(self):
        r = check_sd_min_max(**TWI, extremes_source="observed", n_source="assumed")
        assert r["severity"] == "highly_suspicious"

    def test_unknown_n_gives_n_needed_and_no_verdict(self):
        args = {k: v for k, v in TWI.items() if k != "n"}
        r = check_sd_min_max(**args, extremes_source="observed")
        assert r["severity"] == "indeterminate"
        assert r["n_needed"] == 23884

    @pytest.mark.parametrize("source", ["stated", "logically_necessary", "assumed"])
    def test_floor_needs_observed_extremes(self, source):
        # A scale's end points need not occur: no floor, and this row's SD is
        # far under the ceiling, so it is consistent.
        r = check_sd_min_max(**TWI, extremes_source=source, n_source="stated")
        assert r["severity"] == "consistent"
        assert "floor_skipped" in r

    def test_mean_outside_the_attainable_window(self):
        # 10 values including 0 and 100 have a mean of at least 10.
        r = check_sd_min_max(0.5, 1, 0, 100, 10, decimals=1, decimals_sd=0,
                             extremes_source="observed", n_source="stated")
        assert r["severity"] == "impossible"
        assert "must lie in" in r["explanation"]

    def test_one_outlier_is_honest(self):
        x = [0] * 999 + [1000]
        for s in (st.stdev(x), st.pstdev(x)):
            r = check_sd_min_max(round(st.mean(x), 2), round(s, 2), 0, 1000, 1000,
                                 decimals=2, decimals_sd=2,
                                 extremes_source="observed", n_source="stated")
            assert r["severity"] == "consistent", r["explanation"]


class TestCeiling:
    def test_share_with_impossible_sd(self):
        # A 0/1 variable with mean 0.10 has SD at most sqrt(.1*.9*100/99) = 0.30.
        r = check_sd_min_max(0.10, 0.45, 0, 1, 100, decimals=2, decimals_sd=2,
                             extremes_source="logically_necessary", n_source="stated")
        assert r["severity"] == "impossible"
        ok = check_sd_min_max(0.10, 0.30, 0, 1, 100, decimals=2, decimals_sd=2,
                              extremes_source="logically_necessary", n_source="stated")
        assert ok["severity"] == "consistent"

    def test_assumed_bounds_cap_the_ceiling(self):
        r = check_sd_min_max(0.10, 0.45, 0, 1, 100, decimals=2, decimals_sd=2)
        assert r["severity"] == "highly_suspicious"

    def test_unknown_n_uses_the_supremum(self):
        # n = 2 with 0 and 10: mean 5, sample SD 7.07 -- honest.
        r = check_sd_min_max(5, 7.07, 0, 10, None, decimals=0, decimals_sd=2,
                             extremes_source="stated")
        assert r["severity"] == "consistent"


class TestGuards:
    def test_negative_sd(self):
        assert check_sd_min_max(1, -1, 0, 2)["severity"] == "impossible"

    def test_nonfinite_refused(self):
        assert check_sd_min_max(math.nan, 1, 0, 2)["severity"] == "indeterminate"

    def test_bad_source_refused(self):
        r = check_sd_min_max(1, 1, 0, 2, extremes_source="printed")
        assert r["severity"] == "indeterminate" and "error" in r

    def test_reversed_bounds_refused(self):
        assert check_sd_min_max(1, 1, 2, 0)["severity"] == "indeterminate"


def test_never_accuses_a_real_sample():
    """Random samples, printed at 0-2 decimals with either SD convention and
    their true min, max and N, are never flagged."""
    rng = random.Random(20261206)
    for _ in range(3000):
        n = rng.randint(2, 60)
        if rng.random() < 0.3:
            x = [rng.choice([0, 1, 2, 3, 10, 50]) for _ in range(n)]
        else:
            x = [round(rng.expovariate(1) * 20, 1) for _ in range(n)]
        m = st.mean(x)
        s = st.stdev(x) if rng.random() < 0.5 else st.pstdev(x)
        d = rng.choice([0, 1, 2])
        r = check_sd_min_max(round(m, d), round(s, d), min(x), max(x), n,
                             decimals=d, decimals_sd=d,
                             extremes_source="observed", n_source="stated")
        assert r["severity"] == "consistent", (x, r["explanation"])
