"""
Reading HR's sheet for the office-hours import (report_core.parse_office_hours,
reached in the browser through web_bridge.run_parse_office_hours).

Run: npm run test:py     (needs requirements.txt installed)
"""

import io
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import xlwt

import report_core as core
import web_bridge
from hr_sample import OFFICE, VACATION_DAYS, build_hr_sample


def parse(xls_bytes):
    return json.loads(web_bridge.run_parse_office_hours(xls_bytes))


def day(parsed, n):
    return next(d for d in parsed['days'] if d['date'] == f'2026-07-{n:02d}')


class ParseOfficeHours(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = build_hr_sample()
        cls.parsed = parse(cls.sample)

    def test_month_print_date_and_every_day_of_the_month(self):
        self.assertEqual((self.parsed['year'], self.parsed['month']), (2026, 7))
        self.assertEqual(self.parsed['printDate'], '2026-07-26')
        self.assertEqual([d['date'] for d in self.parsed['days']], [f'2026-07-{n:02d}' for n in range(1, 32)])

    def test_clock_times_are_read_as_hr_entries(self):
        self.assertEqual(day(self.parsed, 1)['intervals'], [{'start': '09:00', 'end': '17:30', 'source': 'hr'}])
        self.assertEqual(
            [(i['start'], i['end']) for i in day(self.parsed, 12)['intervals']],
            [('08:30', '12:30'), ('13:30', '17:00')],
        )
        for n, stays in OFFICE.items():
            complete = [s for s in stays if s[1]]
            self.assertEqual(len(day(self.parsed, n)['intervals']), len(complete), f'day {n}')

    def test_vacation_rows_are_flagged_and_their_placeholder_shift_is_not_a_clock_time(self):
        for n in VACATION_DAYS:
            self.assertTrue(day(self.parsed, n)['vacation'], f'day {n}')
            self.assertEqual(day(self.parsed, n)['intervals'], [], f'day {n}')
        self.assertFalse(day(self.parsed, 1)['vacation'])

    def test_a_clock_in_without_a_clock_out_is_flagged_not_guessed(self):
        self.assertTrue(day(self.parsed, 23)['incomplete'])
        self.assertEqual(day(self.parsed, 23)['intervals'], [])
        self.assertFalse(day(self.parsed, 1)['incomplete'])

    def test_empty_days_have_no_intervals(self):
        self.assertEqual(day(self.parsed, 19), {'date': '2026-07-19', 'vacation': False, 'incomplete': False, 'intervals': []})

    def test_entries_the_apps_own_merge_wrote_are_tagged_when_they_can_be(self):
        """The merge writes home hours and backfilled office hours into the same
        slots HR uses. Coloured ones are recognisable; plain home hours are not
        (hrImport.js matches those against the app's own sessions instead)."""
        intervals = json.dumps([
            {'date': '2026-07-01', 'start': '06:15', 'end': '08:15', 'platform': 'home'},
            {'date': '2026-07-19', 'start': '09:00', 'end': '17:00', 'platform': 'office'},
        ])
        for coloured, home_source in ((True, 'home'), (False, 'hr')):
            merged = bytes(web_bridge.run_merge(self.sample, intervals, coloured, json.dumps({}), True))
            parsed = parse(merged)
            self.assertEqual(
                [(i['start'], i['end'], i['source']) for i in day(parsed, 1)['intervals']],
                [('09:00', '17:30', 'hr'), ('06:15', '08:15', home_source)],
            )
            self.assertEqual(
                [(i['start'], i['end'], i['source']) for i in day(parsed, 19)['intervals']],
                [('09:00', '17:00', 'office_backfill')],
            )

    def test_a_workbook_that_is_not_a_monthly_report_is_rejected(self):
        wb = xlwt.Workbook()
        wb.add_sheet('x').write(0, 0, 'hello')
        buf = io.BytesIO()
        wb.save(buf)
        with self.assertRaises(ValueError):
            web_bridge.run_parse_office_hours(buf.getvalue())


class ClockTimeStr(unittest.TestCase):
    def test_only_real_clock_times_count(self):
        cases = [
            (0.4625, '11:06'), ('8:05', '08:05'), ('17:30', '17:30'),
            ('-', None), ('חופש', None), ('*08:00', None), ('', None), ('abc', None),
        ]
        for value, expected in cases:
            self.assertEqual(core.clock_time_str(value), expected, repr(value))


if __name__ == '__main__':
    unittest.main()
