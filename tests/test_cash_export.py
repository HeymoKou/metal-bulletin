from builder.cash_export import long_gaps


def test_long_gaps_exclude_observed_days_and_ignore_short_breaks():
    assert long_gaps(["2008-06-17", "2008-02-19", "2008-02-15"]) == [
        ["2008-02-20", "2008-06-16"]
    ]
