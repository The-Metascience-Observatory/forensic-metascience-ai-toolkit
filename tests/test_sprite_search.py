"""SPRITE's search must find reconstructions that exist.

`search_exhausted` is never evidence, but it is a check that did not happen.
Before 2026-12-06 the search moved one unit per step inside 10,000 steps and
recomputed the SD over the whole sample each time, so on large samples it
gave up on rows that are plainly feasible: four of five integer rows of TWI
(JPE 2022) Tables 1 and A15, N about 11,500, came back `search_exhausted`.
On 600 real integer samples it missed 53; the current search misses none.
"""
import random
import statistics as st

import numpy as np
import pytest

from forensic_metascience_ai_toolkit.tools import rounding
from forensic_metascience_ai_toolkit.tools.sprite import sprite_reconstruct

KW = dict(bound_source="stated", discreteness_source="stated", data_type="count")


def _matches(dist, mean, sd, n, lo, hi, dm, ds):
    a = np.array(dist)
    m_lo, m_hi = rounding.window(mean, dm, "round_half")
    s_lo, s_hi = rounding.window(sd, ds, "round_half")
    return (len(a) == n and a.min() >= lo and a.max() <= hi
            and m_lo - 1e-9 <= a.mean() < m_hi and s_lo - 1e-9 <= a.std(ddof=1) < s_hi)


@pytest.mark.parametrize("mean,sd,n,lo,hi,dm,ds", [
    (2.61, 0.73, 11536, 1, 4, 2, 2),     # TWI A15, Plants
    (6.08, 1.90, 11575, 3, 14, 2, 2),    # TWI Table 1, Plants
    (1.9, 7.3, 11536, 0, 123, 1, 1),     # TWI A15, Number of contracts
    (0.68, 2.61, 11575, 0, 152, 2, 2),   # TWI Table 1, Number of contracts
])
def test_large_feasible_rows_are_found(mean, sd, n, lo, hi, dm, ds):
    r = sprite_reconstruct(mean, sd, n, scale_min=lo, scale_max=hi, num_samples=5,
                           decimals_mean=dm, decimals_sd=ds, **KW)
    assert r["outcome"] == "found"
    for dist in r["example_distributions"]:
        assert _matches(dist, mean, sd, n, lo, hi, dm, ds)


def test_wide_scale_frequencies_list_only_used_values():
    r = sprite_reconstruct(1.9, 7.3, 11536, scale_min=0, scale_max=123, num_samples=3,
                           decimals_mean=1, decimals_sd=1, **KW)
    assert set(r["value_frequencies"]) <= set(range(0, 124))
    assert 0 in r["value_frequencies"] and 123 in r["value_frequencies"]


def test_near_constant_sample_is_found():
    # 4,997 twos and three stragglers: SD 0.02 at mean 2.00.
    x = [2] * 4997 + [1, 3, 3]
    r = sprite_reconstruct(round(st.mean(x), 2), round(st.stdev(x), 2), len(x),
                           scale_min=1, scale_max=5, num_samples=3,
                           decimals_mean=2, decimals_sd=2, **KW)
    assert r["outcome"] == "found"


def test_real_integer_samples_are_reconstructed():
    rng = random.Random(7)
    for _ in range(150):
        n = rng.choice([5, 10, 20, 30, 50, 100, 300, 1000])
        lo, hi = rng.choice([(1, 5), (1, 7), (0, 10), (0, 100), (0, 3)])
        shape = rng.random()
        centre = (lo + hi) / 2 + (hi - lo) * (shape - .5) * .6
        x = [min(hi, max(lo, int(round(rng.gauss(centre, (hi - lo) * shape / 3)))))
             for _ in range(n)]
        mean, sd = round(st.mean(x), 2), round(st.stdev(x), 2)
        r = sprite_reconstruct(mean, sd, n, scale_min=lo, scale_max=hi, num_samples=5,
                               decimals_mean=2, decimals_sd=2, **KW)
        assert r["outcome"] == "found", (n, lo, hi, mean, sd, r["outcome"])
        for dist in r["example_distributions"]:
            assert _matches(dist, mean, sd, n, lo, hi, 2, 2)


def test_same_seed_same_result():
    a = sprite_reconstruct(4.2, 1.3, 40, scale_min=1, scale_max=7, num_samples=5, **KW)
    b = sprite_reconstruct(4.2, 1.3, 40, scale_min=1, scale_max=7, num_samples=5, **KW)
    assert a["example_distributions"] == b["example_distributions"]
