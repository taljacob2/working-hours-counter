"""
hr_sample.py — builds a synthetic monthly hours sheet shaped like the ones HR
exports from JBClock: clock-in/out times as real time cells, '-' for empty
slots, 'חופש' rows carrying the '*08:00'/'*17:00' nominal shift, a row with a
clock-in but no clock-out, and the print-date footer.

The real files hold personal attendance data and are git-ignored, so tests and
the dev harness use this stand-in instead.

    from hr_sample import build_hr_sample     # bytes of an .xls workbook
    python tests/hr_sample.py                 # (re)writes tests/fixtures/hr_sample.xls
"""

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import xlwt

import report_core as core

YEAR, MONTH = 2026, 7
PRINT_DATE = '26/07/26'

# day of month -> [(clock-in, clock-out), ...]; a clock-out of None is a missing badge.
OFFICE = {
    1:  [('09:00', '17:30')],
    2:  [('09:10', '18:00')],
    5:  [('09:00', '17:00')],
    7:  [('09:00', '17:00')],
    8:  [('08:30', '17:15')],
    12: [('08:30', '12:30'), ('13:30', '17:00')],
    13: [('09:00', '17:00')],
    14: [('09:00', '23:30')],
    15: [('09:00', '17:00')],
    20: [('09:00', '17:00')],
    22: [('09:00', '17:00')],
    23: [('09:05', None)],
}
VACATION_DAYS = (6, 9, 21, 27, 28)


def build_hr_sample():
    layout = core.compute_row_layout(YEAR, MONTH)
    styles = core.build_style_set()

    wb = xlwt.Workbook(encoding='utf-8')
    sheet = wb.add_sheet('Sheet1', cell_overwrite_ok=True)
    meta = core.EmployeeMeta(
        company_name='Example Systems', employee_name='Test Employee',
        employee_code='7', card_number='1001', payroll_number='0',
        start_date='01/01/24', agreement_text='הסכם נוספות 9',
    )
    core.build_skeleton(sheet, layout, meta, styles, PRINT_DATE)

    for day, r in layout.day_rows.items():
        for c in range(2, 9):
            sheet.write(r, c, '-', styles.default)

        if day.day in VACATION_DAYS:
            sheet.write(r, 2, 'חופש', styles.vacation)
            sheet.write(r, 4, '*08:00', styles.default)
            sheet.write(r, 5, '*17:00', styles.default)

        for p, (clock_in, clock_out) in enumerate(OFFICE.get(day.day, [])):
            sheet.write(r, 2 + 2 * p, core.time_str_to_float(clock_in), styles.hour)
            if clock_out:
                sheet.write(r, 3 + 2 * p, core.time_str_to_float(clock_out), styles.hour)

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


if __name__ == '__main__':
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'hr_sample.xls')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(build_hr_sample())
    print(f'Wrote {path}')
