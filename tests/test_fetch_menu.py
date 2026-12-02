"""
fetch_menu.py 테스트 (인터넷 없이 저장된 학교 페이지 HTML로 확인)

실행: python -m unittest discover tests
"""

import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_menu  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures"


def load(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


class EngineeringPageTest(unittest.TestCase):
    """공대식당(신공학관): 중식만, [한식]/[일품] 코너 있음"""

    @classmethod
    def setUpClass(cls):
        cls.parsed = fetch_menu.parse_menu_page(load("ewha_menu_engineering_2026-11-30.html"))

    def test_week_range(self):
        self.assertEqual(self.parsed["weekStart"], date(2026, 11, 30))
        self.assertEqual(self.parsed["weekEnd"], date(2026, 12, 6))

    def test_only_days_with_menu(self):
        # 월~금 중식 5끼만. 토·일(메뉴 없음)은 빠짐
        self.assertEqual([d["date"] for d in self.parsed["days"]],
                         ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"])
        self.assertTrue(all(d["meal"] == "중식" for d in self.parsed["days"]))

    def test_month_boundary_dates(self):
        # 11.30(월) 다음날이 12.01(화)로 올바르게 읽혀야 함
        tue = self.parsed["days"][1]
        self.assertEqual((tue["date"], tue["weekday"]), ("2026-12-01", "화"))

    def test_menus_and_corners(self):
        mon = self.parsed["days"][0]
        self.assertEqual(mon["menus"], ["샤브샤브국", "쌀밥", "감자고로케*케찹", "돈채숙주볶음",
                                        "실곤약야채초무침", "배추김치", "오므라이스&새우까스"])
        self.assertEqual([c["name"] for c in mon["corners"]], ["한식", "일품"])
        self.assertEqual(mon["corners"][1]["menus"], ["오므라이스&새우까스"])  # &amp; 풀림

    def test_numbering_removed(self):
        wed = self.parsed["days"][2]
        self.assertEqual(wed["corners"][1]["menus"],
                         ["도톰왕등심돈까스정식", "토핑선택돈까스정식(갈릭칩&눈꽃치즈&고구마무스)"])


class JinsunmiPageTest(unittest.TestCase):
    """진선미관: 코너 표시 없음, 중식+석식, 토요일 운영"""

    @classmethod
    def setUpClass(cls):
        cls.parsed = fetch_menu.parse_menu_page(load("ewha_menu_jinsunmi_2026-11-30.html"))

    def test_lunch_and_dinner_order(self):
        got = [(d["date"], d["meal"]) for d in self.parsed["days"]]
        self.assertEqual(got, [("2026-11-30", "중식"), ("2026-11-30", "석식"),
                               ("2026-12-02", "중식"), ("2026-12-02", "석식"),
                               ("2026-12-05", "중식")])

    def test_no_corners_key_when_absent(self):
        self.assertNotIn("corners", self.parsed["days"][0])
        self.assertEqual(self.parsed["days"][0]["menus"][0], "잡곡밥")
        self.assertEqual(len(self.parsed["days"][0]["menus"]), 7)  # 끝의 빈 줄은 무시


class HelperTest(unittest.TestCase):
    def test_year_crossing_week(self):
        start = date(2026, 12, 28)
        self.assertEqual(fetch_menu.resolve_day_date("목 (12.31)", start), date(2026, 12, 31))
        self.assertEqual(fetch_menu.resolve_day_date("금 (01.01)", start), date(2027, 1, 1))

    def test_broken_page_raises(self):
        with self.assertRaises(ValueError):
            fetch_menu.parse_menu_page("<html><body>점검 중</body></html>")

    def test_build_url_with_date(self):
        url = fetch_menu.build_url(905, date(2026, 11, 16))
        self.assertIn("articleNo=905", url)
        self.assertIn("srDt=2026-11-16", url)


class MainTest(unittest.TestCase):
    def test_writes_json_and_skips_when_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "weekly-menu.json"
            html_path = FIXTURES / "ewha_menu_engineering_2026-11-30.html"
            self.assertEqual(fetch_menu.main(["--html", str(html_path), "-o", str(out)]), 0)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["week"], "2026-11-30 ~ 2026-12-06")
            self.assertEqual(data["cafeteria"], "신공학관")
            self.assertEqual(data["cafeteriaId"], "engineering")
            self.assertEqual(len(data["days"]), 5)

            # 같은 내용이면 다시 쓰지 않음 (fetchedAt도 그대로)
            before = out.read_text(encoding="utf-8")
            self.assertEqual(fetch_menu.main(["--html", str(html_path), "-o", str(out)]), 0)
            self.assertEqual(out.read_text(encoding="utf-8"), before)

    def test_empty_page_not_saved(self):
        with tempfile.TemporaryDirectory() as tmp:
            page = Path(tmp) / "empty.html"
            page.write_text('<div class="b-date-box"><span>2027.01.04 ~ 2027.01.10</span></div>'
                            '<ul class="b-menu-box"><li class="b-menu-day"><div class="b-day">월 (01.04)</div></li></ul>',
                            encoding="utf-8")
            out = Path(tmp) / "out.json"
            self.assertEqual(fetch_menu.main(["--html", str(page), "-o", str(out)]), 1)
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
