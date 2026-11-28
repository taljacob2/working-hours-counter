"""
A stay that runs past midnight in the HR report (report_core.process_day).

A session counts toward the day it started, so the app hands the report a
home session from 23:00 to 01:00 as one interval of the first day. Its exit is
earlier on the clock than its entry, and the day's total has to count it
forward: two hours, not minus twenty-two.

Run: npm run test:py     (needs requirements.txt installed)
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import xlwt

import report_core as core

HOUR = 1.0 / 24.0
ROW = 5
TUESDAY = 'ג'  # a work day: report_core counts Friday and Saturday as off days


def run_day(home_intervals):
    """process_day on a freshly built row with the given home intervals."""
    sheet = xlwt.Workbook().add_sheet('report')
    backend = core.GeneratedBackend(sheet, core.build_style_set(), total_row=999)
    logs = {'2026-07-14': [dict(iv, platform='home') for iv in home_intervals]}
    return core.process_day(
        backend, ROW, '2026-07-14', TUESDAY, {}, True, logs,
        color_home_hours=False, fill_missing_office=True,
        colour_pos=core.COLOUR_POSITIVE, colour_neg=core.COLOUR_NEGATIVE, colour_vac=core.COLOUR_VACATION,
    )


class StayPastMidnight(unittest.TestCase):
    def test_a_stay_is_counted_forward_across_midnight(self):
        self.assertAlmostEqual(core.interval_length(23 * HOUR, 1 * HOUR), 2 * HOUR)
        self.assertAlmostEqual(core.interval_length(9 * HOUR, 17 * HOUR), 8 * HOUR)
        self.assertEqual(core.interval_length(9 * HOUR, 9 * HOUR), 0)

    def test_a_day_with_a_session_past_midnight_totals_its_real_length(self):
        result = run_day([{'start': '08:00', 'end': '16:00'}, {'start': '23:00', 'end': '01:00'}])
        self.assertTrue(result.is_worked)
        self.assertAlmostEqual(result.total_f, 10 * HOUR)

    def test_a_day_whose_only_session_crosses_midnight_is_a_worked_day(self):
        result = run_day([{'start': '22:00', 'end': '02:30'}])
        self.assertTrue(result.is_worked)
        self.assertAlmostEqual(result.total_f, 4.5 * HOUR)


if __name__ == '__main__':
    unittest.main()
