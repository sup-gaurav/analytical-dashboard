"""Offline tests: no network. Run with `python -m unittest discover -s tests`."""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
_tmp = tempfile.mkdtemp(prefix="crjs-test-")
os.environ["CRJS_DATA_DIR"] = os.path.join(_tmp, "data")
os.environ["CRJS_STATE_DIR"] = os.path.join(_tmp, "state")

from scanner import ats, common, linkedin, naukri, pipeline  # noqa: E402
from scanner.scoring import Scorer  # noqa: E402

FIX = ROOT / "tests" / "fixtures"
SCORING = common.load_json(common.CONFIG / "scoring.json")
LEGACY_EMPLOYERS = common.load_json(common.CONFIG / "employers.json")
ACTIVE_EMPLOYERS = common.load_json(common.CONFIG / "gcc_employers.json") or LEGACY_EMPLOYERS
SCORER = Scorer(SCORING, ACTIVE_EMPLOYERS)
T0 = datetime(2026, 11, 15, 7, 30, tzinfo=timezone.utc)

RICH = ("10+ years of experience leading data analytics teams building dashboards and automated MIS reporting using SAS, Python, SQL, "
        "Advanced Excel, VBA, Macros, Pivot Tables, and Power Query. Experience with Tableau and forecasting. " * 2)


def score(title, company, location="Mumbai, Maharashtra, India", age=5, **extra):
    return SCORER.score({"title": title, "company": company, "location": location, "assume_india": False, **extra}, age)


class TimeTests(unittest.TestCase):
    def test_relative_bounds(self):
        self.assertEqual(common.relative_bounds("3 hours ago"), (3.0, 4.0, "hour"))
        self.assertEqual(common.relative_bounds("Just now"), (0.0, 1.0, "hour"))
        self.assertEqual(common.relative_bounds("1 day ago"), (24.0, 48.0, "day"))
        self.assertEqual(common.relative_bounds("Posted Today"), (0.0, 24.0, "day"))
        self.assertEqual(common.relative_bounds("Posted Yesterday"), (24.0, 48.0, "day"))
        self.assertEqual(common.relative_bounds("Posted 30+ Days Ago")[2], "coarse")
        self.assertIsNone(common.relative_bounds("Actively hiring"))

    def test_window_tightens_day_precision(self):
        posted, earliest, latest, precision = common.posted_estimate(T0, common.relative_bounds("1 day ago"), 30)
        self.assertEqual(earliest, T0 - timedelta(hours=30))
        self.assertEqual(latest, T0 - timedelta(hours=24))
        self.assertEqual(posted, T0 - timedelta(hours=27))
        # a 72h query cannot tighten a "1 day ago" reading
        self.assertEqual(common.posted_estimate(T0, common.relative_bounds("1 day ago"), 72)[1], T0 - timedelta(hours=48))


class LinkedInTests(unittest.TestCase):
    def test_parse_cards(self):
        cards = linkedin.parse_cards((FIX / "linkedin_search.html").read_text())
        self.assertEqual([c["job_id"] for c in cards], ["4470000001", "4470000002"])
        first = cards[0]
        self.assertEqual(first["title"], "AVP - Credit Risk Modelling")
        self.assertEqual(first["company"], "Barclays")
        self.assertEqual(first["company_slug"], "barclays-bank")
        self.assertEqual(first["location"], "Noida, Uttar Pradesh, India")
        self.assertEqual(first["posted_text"], "3 hours ago")
        self.assertEqual(first["url"], "https://www.linkedin.com/jobs/view/4470000001")
        self.assertEqual(cards[1]["posted_text"], "1 day ago")

    def test_parse_detail(self):
        detail = linkedin.parse_detail((FIX / "linkedin_detail.html").read_text())
        self.assertIn("IFRS 9 ECL", detail["description"])
        self.assertEqual(detail["seniority_level"], "Mid-Senior level")
        self.assertEqual(detail["applicants_n"], 24)
        self.assertTrue(detail["reposted"])
        self.assertEqual(detail["apply_url"], "https://search.jobs.barclays/job/noida/avp/13015/1")

    def test_applicants(self):
        self.assertEqual(linkedin.parse_applicants("Over 200 applicants"), 201)
        self.assertEqual(linkedin.parse_applicants("37 applicants"), 37)

    def test_blocked_page_is_not_empty_result(self):
        self.assertTrue(linkedin.looks_blocked("<html><body class='authwall'>Sign in to LinkedIn</body></html>"))
        self.assertEqual(linkedin.parse_cards(""), [])

    def test_company_query_matches_master_prompt(self):
        kw = linkedin.company_keywords("Citi", ["credit risk", "IFRS 9"])
        self.assertEqual(kw, '"Citi" AND ("credit risk" OR "IFRS 9")')
        self.assertIn("f_TPR=r86400", linkedin.public_search_url(kw))


class ScoringTests(unittest.TestCase):
    def test_case_a_sas_python_sql_excel_highest_score(self):
        desc_a = ("10+ years of experience building executive reporting, KPI dashboards, and business insights using SAS, Python, SQL, "
                  "and Advanced Excel (VBA, Macros, Pivot Tables, Power Query). " * 2)
        job_a = score("VP - Data Analytics", "Barclays", "Bengaluru, Karnataka, India", description=desc_a, applicants_n=10)
        self.assertIsNone(job_a["excluded"])
        self.assertEqual(job_a["band"], "Tier 1")
        self.assertGreaterEqual(job_a["score"]["total"], 90)
        self.assertEqual(job_a["score"]["seniority_label"], "VP / Director / Head")
        self.assertIn("SAS", job_a["matched"]["sas"])
        self.assertEqual(set(job_a["matched"]["core_stack"]), {"Python", "SQL", "Advanced Excel"})
        self.assertEqual(job_a["penalized"], [])
        self.assertEqual(job_a["score"]["penalty"], 0)

    def test_case_b_python_sql_excel_no_sas_strictly_below_a(self):
        desc_a = ("10+ years of experience building executive reporting, KPI dashboards, and business insights using SAS, Python, SQL, "
                  "and Advanced Excel (VBA, Macros, Pivot Tables, Power Query). " * 2)
        desc_b = ("10+ years of experience building executive reporting, KPI dashboards, and business insights using Python, SQL, "
                  "and Advanced Excel (VBA, Macros, Pivot Tables, Power Query). " * 2)
        job_a = score("VP - Data Analytics", "Barclays", "Bengaluru, Karnataka, India", description=desc_a, applicants_n=10)
        job_b = score("VP - Data Analytics", "Barclays", "Bengaluru, Karnataka, India", description=desc_b, applicants_n=10)
        self.assertIsNone(job_b["excluded"])
        self.assertGreater(job_b["score"]["total"], 75)
        self.assertLess(job_b["score"]["total"], job_a["score"]["total"])

    def test_case_c_sas_python_sql_java_scala_downgraded(self):
        desc_a = ("10+ years of experience building executive reporting, KPI dashboards, and business insights using SAS, Python, SQL, "
                  "and Advanced Excel (VBA, Macros, Pivot Tables, Power Query). " * 2)
        desc_c = ("10+ years of experience building executive reporting and data pipelines using SAS, Python, SQL, Java, and Scala. " * 2)
        job_a = score("VP - Data Analytics", "Barclays", "Bengaluru, Karnataka, India", description=desc_a, applicants_n=10)
        job_c = score("VP - Data Analytics", "Barclays", "Bengaluru, Karnataka, India", description=desc_c, applicants_n=10)
        self.assertEqual(set(job_c["penalized"]), {"Java", "Scala"})
        self.assertGreater(job_c["score"]["penalty"], 0)
        self.assertLess(job_c["score"]["total"], job_a["score"]["total"])

    def test_case_d_software_heavy_heavily_downgraded(self):
        desc_d = ("8+ years of experience building backend services and distributed systems using Python + C++ + Go + JavaScript. " * 2)
        job_d = score("Senior Manager - Analytics", "Some Tech Pvt Ltd", "Bengaluru, Karnataka, India", description=desc_d, applicants_n=10)
        self.assertEqual(set(job_d["penalized"]), {"C++", "Go", "JavaScript"})
        self.assertGreaterEqual(job_d["score"]["penalty"], 21)
        self.assertEqual(job_d["excluded"], "below_threshold")
        self.assertLess(job_d["score"]["total"], 60)

    def test_word_boundary_no_false_positives_on_english_text(self):
        desc = ("10+ years of experience as Business Analytics Director working with HR and R&D teams on go-to-market strategy, "
                "helping stakeholders go live with dashboards using SAS, SQL, and Excel. " * 2)
        job = score("Director, Business Analytics", "Deloitte", "Mumbai, Maharashtra, India", description=desc, applicants_n=10)
        self.assertEqual(job["penalized"], [])
        self.assertEqual(job["score"]["penalty"], 0)
        self.assertIsNone(job["excluded"])

    def test_experience_filter_excludes_below_8_years(self):
        for phrase in ("5-6 years of experience", "3-5 years experience", "5+ years of experience", "7-10 years of relevant experience"):
            with self.subTest(phrase=phrase):
                desc = f"Lead analytics and reporting teams. Requirements: {phrase} in SQL, SAS, and Python. " * 2
                job = score("Senior Manager - Analytics", "Barclays", description=desc, applicants_n=10)
                self.assertEqual(job["excluded"], "low_experience")

    def test_experience_filter_approves_8_plus_and_uses_highest_min(self):
        for phrase in ("8+ years of experience", "8-12 years of experience", "10+ years in analytics and 3+ years in Python"):
            with self.subTest(phrase=phrase):
                desc = f"Lead analytics and reporting teams. Requirements: {phrase} with SAS, SQL, and Excel. " * 2
                job = score("Director, Business Analytics", "Barclays", description=desc, applicants_n=10)
                self.assertIsNone(job["excluded"])
                self.assertGreaterEqual(job["exp_years"]["min"], 8)
        multi = score("VP - Data Analytics", "Barclays", description="10+ years in analytics and 3+ years in Python. " * 2, applicants_n=10)
        self.assertEqual(multi["exp_years"]["min"], 10)

    def test_non_experience_years_are_ignored(self):
        desc = "Join a bank with 100 years of banking heritage executing our 5-year strategy and past 3 years growth roadmap. " * 2
        self.assertIsNone(SCORER.extract_experience("VP - Data Analytics\n" + desc))

    def test_analyst_titles_require_8_plus_years_and_rank_below_leadership(self):
        plain_no_exp = "Build dashboards using SAS, Python, SQL, and Advanced Excel. " * 3
        self.assertEqual(score("Data Analyst", "Barclays", description=plain_no_exp)["excluded"], "analyst_level")
        self.assertEqual(score("Senior Data Analyst", "Barclays", description=plain_no_exp)["excluded"], "analyst_level")

        exp9 = "9+ years of experience in analytics using SAS, Python, SQL, and Advanced Excel. " * 3
        sr_analyst = score("Senior Data Analyst", "Barclays", description=exp9, applicants_n=10)
        mgr = score("Analytics Manager", "Barclays", description=exp9, applicants_n=10)
        sr_mgr = score("Senior Manager - Analytics", "Barclays", description=exp9, applicants_n=10)
        avp = score("AVP - Data Analytics", "Barclays", description=exp9, applicants_n=10)
        vp = score("VP - Data Analytics", "Barclays", description=exp9, applicants_n=10)

        self.assertIsNone(sr_analyst["excluded"])
        self.assertLessEqual(sr_analyst["score"]["total"], 74)
        self.assertEqual(sr_analyst["band"], "Tier 3")
        self.assertLessEqual(mgr["score"]["total"], 84)
        self.assertLessEqual(sr_mgr["score"]["total"], 89)
        self.assertEqual(avp["score"]["seniority_label"], "AVP / Associate Director")
        self.assertEqual(vp["score"]["seniority_label"], "VP / Director / Head")
        self.assertEqual(vp["band"], "Tier 1")
        self.assertLess(sr_analyst["score"]["total"], mgr["score"]["total"])
        self.assertLess(mgr["score"]["total"], sr_mgr["score"]["total"])
        self.assertLess(sr_mgr["score"]["total"], avp["score"]["total"])
        self.assertLess(avp["score"]["total"], vp["score"]["total"])

    def test_exclusions(self):
        self.assertEqual(score("Software Engineer - Data Platform", "Citi", "Chennai")["excluded"], "engineering")
        self.assertIsNone(score("Director, Business Analytics", "Deloitte", "Pune", description=RICH)["excluded"])
        self.assertEqual(score("Data Analyst Intern", "Goldman Sachs")["excluded"], "junior")
        self.assertEqual(score("VP - Data Analytics", "Citi", "London, United Kingdom")["excluded"], "non_india")
        self.assertEqual(score("Receptionist", "Bajaj Finance Limited")["excluded"], "irrelevant")

    def test_adjacent_title_needs_analytical_context_once_read(self):
        plain = "10+ years of experience coordinating office logistics and vendor invoices across regions. " * 3
        self.assertEqual(score("Senior Manager, Consultant", "Barclays", description=plain)["excluded"], "no_analytical_context")
        self.assertIsNone(score("Senior Manager, Consultant", "Barclays", description=RICH)["excluded"])

    def test_senior_analyst_seniority_label(self):
        self.assertEqual(score("Senior Data Analyst", "Deutsche Bank")["score"]["seniority_label"], "Senior Analyst / Consultant")

    def test_employer_aliases(self):
        # These assertions describe the legacy registry; the GCC registry has different aliases and IDs.
        legacy = Scorer(SCORING, LEGACY_EMPLOYERS)
        cases = {"JPMorganChase": "jpmorgan-chase", "Citi": "citi", "Citigroup": "citi", "KPMG India": "kpmg", "EY": "ey",
                 "PwC Acceleration Centers in India": "pwc", "Bajaj Finance Limited": "bajaj-finserv", "SMFG India Credit": "fullerton-india",
                 "S&P Global": "s-p-global-market-intelligence", "Moody's": "moody-s-analytics", "Accenture in India": "accenture",
                 "TD Securities": "td-bank", "Kotak Mahindra Bank": "kotak-mahindra-bank"}
        for name, expected in cases.items():
            hit = legacy.match_employer(name)
            self.assertEqual(hit and hit["id"], expected, name)
        for name in ("Citizens Bank", "Jupiter Wagons", "Credila", "Bain Capital", "ICICI Lombard", "HDFC Life", "Bajaj Auto"):
            self.assertIsNone(legacy.match_employer(name), name)

    def test_freshness_points_decay(self):
        self.assertGreater(SCORER.freshness(5, 10), SCORER.freshness(40, 10))
        self.assertGreater(SCORER.freshness(40, 10), SCORER.freshness(200, 500))


class AtsTests(unittest.TestCase):
    class FakeResp:
        def __init__(self, payload, status=200):
            self.payload, self.status_code = payload, status

        def json(self):
            return self.payload

    def test_workday_filters_india_and_relevance(self):
        listing = {"total": 3, "jobPostings": [
            {"title": "Senior Data Analyst", "externalPath": "/job/Mumbai/SDA_R1", "locationsText": "Mumbai", "postedOn": "Posted Today", "bulletFields": ["R1"]},
            {"title": "Business Analyst", "externalPath": "/job/London/BA_R2", "locationsText": "London", "postedOn": "Posted Today", "bulletFields": ["R2"]},
            {"title": "Receptionist", "externalPath": "/job/Pune/Rec_R3", "locationsText": "Pune", "postedOn": "Posted Today", "bulletFields": ["R3"]}]}
        detail = {"jobPostingInfo": {"jobDescription": "<p>SAS Python SQL</p>", "startDate": "2026-11-15", "location": "Mumbai, India"}}

        class FakeHttp:
            requests = 0

            def post(self, url, **kw):
                # tenant rejects the country facet -> adapter must retry without it and filter itself
                if kw["json"]["appliedFacets"]:
                    return AtsTests.FakeResp({}, 400)
                return AtsTests.FakeResp(listing)

            def get(self, url, **kw):
                return AtsTests.FakeResp(detail)

        emp = {"name": "Deutsche Bank", "ats": {"type": "workday", "host": "db.wd3.myworkdayjobs.com", "site": "DBWebsite"}}
        rows, status = ats.scan_employer(FakeHttp(), emp, ["data analyst"], {"max_pages": 1}, common.Budget(60))
        self.assertEqual(status["state"], "ok")
        self.assertEqual([r["title"] for r in rows], ["Senior Data Analyst"])
        self.assertEqual(rows[0]["url"], "https://db.wd3.myworkdayjobs.com/DBWebsite/job/Mumbai/SDA_R1")
        self.assertIn("SAS Python SQL", rows[0]["description"])
        self.assertEqual(ats.posted_from_row(rows[0], T0)[3], "day")

    def test_ashby_filters_india_and_relevance(self):
        payload = {"jobs": [
            {"id": "a1", "title": "Senior Data Analyst", "location": "Bengaluru, India", "secondaryLocations": [],
             "jobUrl": "https://jobs.ashbyhq.com/x/a1", "applyUrl": "https://jobs.ashbyhq.com/x/a1/application",
             "publishedAt": "2026-11-15T05:00:00Z", "descriptionPlain": "SAS Python SQL Advanced Excel"},
            {"id": "a2", "title": "Business Analyst", "location": "New York, USA", "secondaryLocations": [],
             "jobUrl": "https://jobs.ashbyhq.com/x/a2"},
            {"id": "a3", "title": "Office Manager", "location": "Mumbai, India", "secondaryLocations": [],
             "jobUrl": "https://jobs.ashbyhq.com/x/a3"},
        ]}

        class FakeHttp:
            requests = 0

            def get(self, url, **kw):
                return AtsTests.FakeResp(payload)

        emp = {"name": "ExampleAshby", "ats": {"type": "ashby", "board": "example"}}
        rows, status = ats.scan_employer(FakeHttp(), emp, [], {}, common.Budget(60))
        self.assertEqual(status["state"], "ok")
        self.assertEqual([r["title"] for r in rows], ["Senior Data Analyst"])
        self.assertEqual(rows[0]["platform"], "ashby")
        self.assertEqual(ats.posted_from_row(rows[0], T0)[3], "hour")

    def test_eightfold_pcsx_and_v2(self):
        pcsx_payload = {"data": {"positions": [
            {"id": 101, "name": "Director, Quantitative Analytics", "locations": ["Bengaluru, India"],
             "postedTs": 1797292800, "positionUrl": "/careers/job/101"},
            {"id": 102, "name": "Director, Analytics", "locations": ["Austin, USA"],
             "postedTs": 1797292800, "positionUrl": "/careers/job/102"},
            {"id": 103, "name": "Receptionist", "locations": ["Mumbai, India"],
             "postedTs": 1797292800, "positionUrl": "/careers/job/103"},
        ]}}
        v2_payload = {"positions": [
            {"id": 201, "name": "VP, Data Analytics", "location": "Hyderabad, India", "locations": ["Hyderabad, India"],
             "t_create": 1795024449, "canonicalPositionUrl": "https://portal.example/job/201", "job_description": "<p>SAS Python SQL</p>"},
        ]}

        class FakeHttp:
            def __init__(self, payload):
                self.payload = payload

            def get(self, url, **kw):
                return AtsTests.FakeResp(self.payload)

        emp_p = {"name": "PayPal", "ats": {"type": "eightfold", "host": "paypal.eightfold.ai", "domain": "paypal.com", "api": "pcsx"}}
        rows_p, st_p = ats.scan_employer(FakeHttp(pcsx_payload), emp_p, [], {"workday_terms": ["analytics"]}, common.Budget(60))
        self.assertEqual(st_p["state"], "ok")
        self.assertEqual([r["title"] for r in rows_p], ["Director, Quantitative Analytics"])
        self.assertEqual(rows_p[0]["url"], "https://paypal.eightfold.ai/careers/job/101")
        self.assertEqual(ats.posted_from_row(rows_p[0], T0)[3], "hour")

        emp_v = {"name": "HSBC", "ats": {"type": "eightfold", "host": "hsbc.eightfold.ai", "domain": "hsbc.com", "api": "v2"}}
        rows_v, st_v = ats.scan_employer(FakeHttp(v2_payload), emp_v, [], {"workday_terms": ["analytics"]}, common.Budget(60))
        self.assertEqual(st_v["state"], "ok")
        self.assertEqual([r["title"] for r in rows_v], ["VP, Data Analytics"])
        self.assertIn("SAS Python SQL", rows_v[0]["description"])

    def test_phenom_filters_india_and_relevance(self):
        payload = {"refineSearch": {"data": {"jobs": [
            {"jobId": "PH1", "title": "Lead - Pricing Analytics", "location": "Hyderabad, India",
             "applyUrl": "https://example.wd1.myworkdayjobs.com/j1", "postedDate": "2026-12-20T00:00:00.000+0000",
             "descriptionTeaser": "Lead analytics with SAS and SQL."},
            {"jobId": "PH2", "title": "Analytics Manager", "location": "London, UK"},
            {"jobId": "PH3", "title": "Facility Coordinator", "location": "Pune, India"},
        ]}}}

        class FakeHttp:
            def post(self, url, **kw):
                return AtsTests.FakeResp(payload)

        emp = {"name": "Marsh", "ats": {"type": "phenom", "host": "careers.marsh.com", "prefix": "/global/en"}}
        rows, status = ats.scan_employer(FakeHttp(), emp, [], {"workday_terms": ["analytics"]}, common.Budget(60))
        self.assertEqual(status["state"], "ok")
        self.assertEqual([r["title"] for r in rows], ["Lead - Pricing Analytics"])
        self.assertEqual(rows[0]["posted_date"], "2026-12-20")
        self.assertEqual(rows[0]["platform"], "phenom")

    def test_successfactors_parses_rows(self):
        html_doc = '''<table>
        <tr class="data-row"><td><a class="jobTitle-link" href="/job/Bangalore-Pricing-Data-Analyst-KA/1460121833/">Pricing Data Analyst</a></td>
        <td class="jobLocation">Bangalore, IN</td><td class="jobDate">Dec 20, 2026</td></tr>
        <tr class="data-row"><td><a class="jobTitle-link" href="/job/Zurich-Data-Analyst/1460121999/">Data Analyst</a></td>
        <td class="jobLocation">Zurich, CH</td><td class="jobDate">Dec 20, 2026</td></tr>
        </table>'''

        class FakeResp:
            status_code = 200
            text = html_doc

        class FakeHttp:
            def get(self, url, **kw):
                return FakeResp()

        emp = {"name": "Swiss Re", "ats": {"type": "successfactors", "host": "careers.swissre.com"}}
        rows, status = ats.scan_employer(FakeHttp(), emp, [], {"workday_terms": ["analytics"]}, common.Budget(60))
        self.assertEqual(status["state"], "ok")
        self.assertEqual([r["title"] for r in rows], ["Pricing Data Analyst"])
        self.assertEqual(rows[0]["job_id"], "1460121833")
        self.assertEqual(rows[0]["posted_date"], "2026-12-20")

    def test_amazon_parses_jobs(self):
        payload = {"jobs": [
            {"id_icims": "10636041", "title": "Principal Business Intelligence Engineer", "normalized_location": "Hyderabad, Telangana, IND",
             "posted_date": "December 22, 2026", "job_path": "/en/jobs/10636041/bi", "description": "SQL Python", "basic_qualifications": "10+ years"},
            {"id_icims": "10636042", "title": "Warehouse Associate", "normalized_location": "Mumbai, India",
             "posted_date": "December 22, 2026", "job_path": "/en/jobs/10636042/wh"},
        ]}

        class FakeHttp:
            def get(self, url, **kw):
                return AtsTests.FakeResp(payload)

        emp = {"name": "Amazon", "ats": {"type": "amazon"}}
        rows, status = ats.scan_employer(FakeHttp(), emp, [], {"workday_terms": ["analytics"]}, common.Budget(60))
        self.assertEqual(status["state"], "ok")
        self.assertEqual([r["title"] for r in rows], ["Principal Business Intelligence Engineer"])
        self.assertEqual(rows[0]["posted_date"], "2026-12-22")
        self.assertEqual(rows[0]["platform"], "amazon")

    def test_workday_cluster_pace_key(self):
        self.assertEqual(common.Http._pace_key("barclays.wd3.myworkdayjobs.com"), "wd3.myworkdayjobs.com")
        self.assertEqual(common.Http._pace_key("db.wd3.myworkdayjobs.com"), "wd3.myworkdayjobs.com")
        self.assertEqual(common.Http._pace_key("boards-api.greenhouse.io"), "boards-api.greenhouse.io")

    def test_workday_country_facet_and_india_search_modes(self):
        seen_bodies = []

        class FakeHttp:
            requests = 0

            def post(self, url, **kw):
                seen_bodies.append(kw["json"])
                return AtsTests.FakeResp({"total": 0, "jobPostings": []})

            def get(self, url, **kw):
                return AtsTests.FakeResp({})

        emp_cf = {"name": "HP Inc.", "ats": {"type": "workday", "host": "hp.wd5.myworkdayjobs.com", "site": "ExternalCareerSite", "country_facet": "Location_Country"}}
        _, st_cf = ats.scan_employer(FakeHttp(), emp_cf, [], {"workday_terms": ["analyst"], "max_pages": 1}, common.Budget(60))
        self.assertEqual(st_cf["state"], "ok")
        self.assertEqual(seen_bodies[0]["appliedFacets"], {"Location_Country": [ats.WORKDAY_INDIA]})
        self.assertEqual(seen_bodies[0]["searchText"], "analyst")

        seen_bodies.clear()
        emp_is = {"name": "Cisco", "ats": {"type": "workday", "host": "cisco.wd5.myworkdayjobs.com", "site": "Cisco_Careers", "india_search": True}}
        _, st_is = ats.scan_employer(FakeHttp(), emp_is, [], {"workday_terms": ["analyst"], "max_pages": 1}, common.Budget(60))
        self.assertEqual(st_is["state"], "ok")
        self.assertEqual(seen_bodies[0]["appliedFacets"], {})
        self.assertEqual(seen_bodies[0]["searchText"], "analyst India")

    def test_is_india_rejects_us_indiana(self):
        for bad in ("Indianapolis, IN", "IN - Gary", "Indian Head, MD", "Fort Wayne, Indiana"):
            with self.subTest(bad=bad):
                self.assertFalse(ats._is_india(bad))
        for good in ("Bangalore, IN", "IN - Hyderabad", "IND-Pune", "Bengaluru, Karnataka, India"):
            with self.subTest(good=good):
                self.assertTrue(ats._is_india(good))

    def test_workday_config_has_no_duplicates(self):
        emp_doc = common.load_json(common.CONFIG / "gcc_employers.json")
        src_doc = common.load_json(common.CONFIG / "gcc_listing_sources.json")
        self.assertEqual(len(emp_doc["employers"]), 200)
        ids = [e["id"].lower() for e in emp_doc["employers"]] + [s["id"].lower() for s in src_doc]
        self.assertEqual(len(ids), len(set(ids)))
        wd_pairs = [
            (x["ats"]["host"].lower(), x["ats"]["site"].lower())
            for x in list(emp_doc["employers"]) + list(src_doc)
            if (x.get("ats") or {}).get("type") == "workday" and not x.get("same_as")
        ]
        self.assertEqual(len(wd_pairs), len(set(wd_pairs)))
        self.assertGreaterEqual(len(wd_pairs), 155)

    def test_failed_portal_is_a_gap_not_zero(self):
        class Boom:
            def post(self, *a, **k):
                raise ConnectionError("dns")
        emp = {"name": "X", "ats": {"type": "workday", "host": "x.wd1.myworkdayjobs.com", "site": "X"}}
        rows, status = ats.scan_employer(Boom(), emp, ["credit risk"], {}, common.Budget(60))
        self.assertEqual((rows, status["state"]), ([], "error"))


class NaukriTests(unittest.TestCase):
    def test_search_url(self):
        self.assertEqual(naukri.search_url("credit risk avp", "mumbai", 10, ["25to50"]),
                         "https://www.naukri.com/credit-risk-avp-jobs-in-mumbai?k=credit%20risk%20avp&l=mumbai&experience=10&ctcFilter=25to50&jobAge=1")

    def test_captcha_is_reported_not_bypassed(self):
        class Resp:
            status_code, text = 406, '{"message":"recaptcha required"}'

        class FakeHttp:
            def get(self, *a, **k):
                return Resp()
        rows, status = naukri.canary(FakeHttp())
        self.assertEqual((rows, status["state"]), ([], "interaction_required"))

    def test_scan_stops_on_captcha(self):
        calls = []

        class Resp:
            status_code, text = 406, '{"message":"recaptcha required"}'

        class FakeHttp:
            def get(self, *a, **k):
                calls.append(a[0])
                return Resp()

        rows, status = naukri.scan(FakeHttp(), [{"k": "vp analytics", "experience": 10}, {"k": "director analytics", "experience": 10}])
        self.assertEqual((rows, status["state"], len(calls)), ([], "interaction_required", 1))


class PipelineTests(unittest.TestCase):
    """End-to-end with every network call replaced."""

    def setUp(self):
        # Isolate writes even when another test module imported scanner before this module.
        from scanner import digest
        self.path_patch = patch.multiple(pipeline, DATA=Path(_tmp) / "data", ARCHIVE=Path(_tmp) / "state" / "archive.json")
        self.digest_patch = patch.object(digest, "DATA", Path(_tmp) / "data")
        self.path_patch.start()
        self.digest_patch.start()
        self.addCleanup(self.path_patch.stop)
        self.addCleanup(self.digest_patch.stop)
        self.orig = (linkedin.search, linkedin.fetch_detail, ats.scan_employer, naukri.canary, pipeline.now_utc, linkedin.resolve_company_ids)
        for name in ("data", "state"):
            folder = Path(_tmp) / name
            if folder.exists():
                for f in folder.iterdir():
                    f.unlink()

    def tearDown(self):
        (linkedin.search, linkedin.fetch_detail, ats.scan_employer, naukri.canary, pipeline.now_utc, linkedin.resolve_company_ids) = self.orig

    def run_scan(self, cards_by_query, ats_rows=None, argv=("--max-details", "20"), warm_cache=True):
        def fake_search(http, keywords, location, seconds, max_pages, budget, company_ids=None, workplace_type=None):
            haystack = keywords + " | " + " ".join(company_ids or [])
            for needle, cards in cards_by_query.items():
                if needle in haystack:
                    return [dict(c) for c in cards if c.get("_max_window", 0) <= 0 or seconds >= c["_max_window"] * 3600], {"state": "ok", "pages": 1, "returned": len(cards), "capped": False}
            return [], {"state": "ok", "pages": 1, "returned": 0, "capped": False}

        def fake_detail(http, job_id):
            return {"description": RICH, "applicants_text": "Be among the first 25 applicants", "applicants_n": 24, "apply_url": f"https://apply.example/{job_id}"}

        def fake_ats(http, emp, terms, settings, budget):
            if ats_rows and emp["id"] in ats_rows:
                return [dict(r) for r in ats_rows[emp["id"]]], {"state": "ok", "returned": len(ats_rows[emp["id"]])}
            return [], {"state": "error", "error": "offline"}

        linkedin.search, linkedin.fetch_detail, ats.scan_employer = fake_search, fake_detail, fake_ats
        # every employer resolves to a fake company id equal to its query term, except UBS (keyword fallback)
        linkedin.resolve_company_ids = lambda http, names, accept: [] if names[0] == "UBS" else [{"id": "id:" + names[0], "name": names[0]}]
        naukri.canary = lambda http, *a, **k: ([], {"state": "interaction_required"})
        sys.argv = ["pipeline", *argv]
        # Mocked portal scenarios need explicit portal targets, not the production source catalog.
        test_portals = {e["id"]: e["ats"] for e in LEGACY_EMPLOYERS["employers"]
                        if e["id"] in {"barclays", "deutsche-bank", "genpact"}}

        def fixture_load(path, default=None):
            if path == pipeline.ARCHIVE and warm_cache and not path.exists():
                return {"learned": {e["id"]: {"ids_rule": pipeline.IDS_RULE, "ids_at": common.iso(common.now_utc()),
                                     "linkedin_ids": [] if e["query"] == "UBS" else [{"id": "id:" + e["query"], "name": e["name"]}]}
                                    for e in ACTIVE_EMPLOYERS["employers"]}}
            if path.name == "gcc_listing_sources.json":
                return []
            if path.name == "gcc_employers.json":
                return {**ACTIVE_EMPLOYERS, "employers": [
                    {**e, "ats": test_portals.get(e["id"])} for e in ACTIVE_EMPLOYERS["employers"]
                ]}
            return common.load_json(path, default)

        with patch.object(pipeline, "load_json", side_effect=fixture_load):
            pipeline.main()
        data = Path(os.environ["CRJS_DATA_DIR"])
        return json.loads((data / "jobs.json").read_text())["jobs"], json.loads((data / "status.json").read_text())

    def card(self, job_id, title, company, location, posted, **extra):
        return {"job_id": job_id, "title": title, "company": company, "company_slug": company.lower().replace(" ", "-"), "location": location,
                "posted_text": posted, "posted_date": None, "badge": "", "url": f"https://www.linkedin.com/jobs/view/{job_id}", **extra}

    def test_dedup_across_queries_and_platforms(self):
        avp = self.card("1", "VP - Data Analytics", "Barclays", "Noida, Uttar Pradesh, India", "3 hours ago")
        jobs, status = self.run_scan(
            {"id:Barclays": [avp], '"VP"': [avp], "id:JPMorgan": [self.card("2", "Director, Business Analytics", "JPMorganChase", "Mumbai Metropolitan Region", "14 hours ago")]},
            ats_rows={"barclays": [{"company": "Barclays", "title": "VP - Data Analytics", "location": "Noida", "url": "https://search.jobs.barclays/x", "job_id": "R9", "platform": "workday", "posted_text": "Posted Today"}]},
        )
        by_title = {j["title"]: j for j in jobs}
        self.assertEqual(len(jobs), 2)
        barclays = by_title["VP - Data Analytics"]
        self.assertEqual(barclays["platforms"], ["linkedin", "workday"])
        self.assertEqual(barclays["posted_source"], "linkedin")  # LinkedIn is the source of truth for time
        self.assertEqual(barclays["precision"], "hour")
        self.assertGreaterEqual(len([v for s in barclays["sources"] for v in s["via"]]), 3)
        self.assertEqual(barclays["band"], "Tier 1")
        self.assertEqual(barclays["apply_url"], "https://apply.example/1")
        self.assertEqual(status["state"], "complete")
        self.assertEqual(status["sources"]["naukri"]["state"], "interaction_required")
        self.assertEqual(status["ats"]["barclays"]["state"], "ok")
        self.assertEqual(status["ats"]["deutsche-bank"]["state"], "error")
        self.assertEqual([p["id"] for p in status["phases"]], [1, 2, "2b", 3, 4, 5, 6])

    def test_secondary_window_only_when_primary_is_thin(self):
        many = [self.card(str(100 + i), f"VP - Data Analytics {i}", "Barclays", "Pune, Maharashtra, India", "2 hours ago") for i in range(12)]
        jobs, status = self.run_scan({"id:Barclays": many})
        self.assertFalse(status["secondary_window_used"])
        self.assertEqual(status["funnel"]["qualified_primary"], 12)

    def test_rescan_keeps_first_reading_and_first_seen(self):
        card = self.card("7", "Director, Business Analytics", "KPMG India", "Mumbai, Maharashtra, India", "5 hours ago")
        first, _ = self.run_scan({"id:KPMG": [card]})
        second, _ = self.run_scan({"id:KPMG": [dict(card, posted_text="5 hours ago")]})
        self.assertEqual(first[0]["first_seen"], second[0]["first_seen"])
        self.assertEqual(len(second), 1)

    def test_company_filter_and_keyword_fallback(self):
        _, status = self.run_scan({})
        modes = {q["label"]: q["mode"] for q in status["queries"] if q["kind"] == "company" and q["window_hours"] == 30}
        self.assertEqual(modes["Barclays"], "company_filter")
        self.assertEqual(modes["UBS"], "keyword")
        barclays = next(q for q in status["queries"] if q["label"] == "Barclays")
        self.assertNotIn("Barclays", barclays["keywords"])  # the employer is constrained by id, not by keyword
        self.assertTrue(status["secondary_window_used"])

    def test_cold_cache_searches_before_throttled_id_refresh(self):
        order = []
        real_prepare = pipeline.Scan.run_linkedin

        def search(scan, *args):
            order.append("search")
            return real_prepare(scan, *args)

        real_main = pipeline.main

        def main():
            def blocked(*args):
                order.append("lookup")
                raise linkedin.Throttled("HTTP 429")
            linkedin.resolve_company_ids = blocked
            real_main()

        with patch.object(pipeline.Scan, "run_linkedin", search), patch.object(pipeline, "main", main):
            _, status = self.run_scan({}, warm_cache=False)
        phase = status["phases"][1]
        self.assertEqual(order, ["search", "search", "search", "lookup"])
        self.assertEqual(phase["attempted"], phase["queries"])
        self.assertEqual(phase["completed"], phase["queries"])
        self.assertEqual(phase["keyword_fallback"], phase["queries"])
        self.assertEqual(status["sources"]["linkedin"]["id_refresh"], {"attempted": 1, "refreshed": 0, "stopped": "HTTP 429"})

    def test_failed_search_is_attempted_but_not_completed(self):
        real_main = pipeline.main

        def main():
            linkedin.search = lambda *args: ([], {"state": "http_503", "pages": 1, "returned": 0})
            real_main()

        with patch.object(pipeline, "main", main):
            _, status = self.run_scan({}, argv=("--max-queries", "2", "--no-secondary"))
        phase = status["phases"][1]
        self.assertEqual((phase["attempted"], phase["completed"], phase["outcomes"]), (2, 0, {"http_503": 2}))

    def test_invalid_shard_ranges(self):
        for kind in ("employer", "skill"):
            for args in ([f"--{kind}-start", "-1"], [f"--{kind}-start", "2", f"--{kind}-end", "1"]):
                with self.subTest(args=args), patch.object(sys, "argv", ["pipeline", *args]), self.assertRaises(SystemExit) as err:
                    pipeline.main()
                self.assertEqual(err.exception.code, 2)

    def test_primary_shard_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shard-1.json"
            card = self.card("1", "VP - Data Analytics", "Barclays", "Mumbai, India", "2 hours ago")
            with patch.object(sys, "argv", ["pipeline", "--employer-start", "1", "--employer-end", "2", "--skill-end", "1",
                                            "--linkedin-shard-out", str(path)]), patch.object(linkedin, "search", return_value=(
                    [card], {"state": "ok", "returned": 1})), patch.object(pipeline.Scan, "publish", side_effect=AssertionError), \
                    patch.object(naukri, "canary", side_effect=AssertionError):
                pipeline.main()
            data = json.loads(path.read_text())
            self.assertEqual(len(data["queries"]), 2)
            self.assertEqual({q["id"] for q in data["queries"]}, {"S01", "C02"})
            self.assertEqual(len(data["observations"]), 2)
            self.assertFalse(pipeline.ARCHIVE.exists())
            (Path(tmp) / "duplicate.json").write_bytes(path.read_bytes())
            with patch.object(pipeline.Scan, "run_linkedin", side_effect=AssertionError):
                jobs, status = self.run_scan({}, argv=("--linkedin-shards-in", tmp, "--no-secondary"))
            self.assertEqual(len(jobs), 1)
            self.assertEqual(status["funnel"]["observations"], 2)
            self.assertEqual(status["phases"][1]["completed"], 1)
            self.assertGreater(status["phases"][1]["outcomes"]["skipped_missing_shard"], 0)
            self.assertEqual(set(jobs[0]["sources"][0]["via"]), {q["id"] for q in data["queries"]})

    def test_generic_grade_title_is_classified_from_description(self):
        generic = self.card("55", "3562971-Manager", "EXL", "Gurugram, Haryana, India", "4 hours ago")
        offtopic = self.card("56", "Receptionist", "EXL", "Gurugram, Haryana, India", "4 hours ago")
        jobs, _ = self.run_scan({"id:EXL": [generic, offtopic]})
        self.assertEqual([j["title"] for j in jobs], ["3562971-Manager"])
        self.assertEqual(jobs[0]["score"]["role"], 24)
        self.assertIn("Generic grade title", jobs[0]["score"]["role_class"])
        # the same bare title from an untargeted skill search is not kept
        jobs, _ = self.run_scan({'"VP"': [self.card("57", "Manager", "Unknown Co", "Pune", "2 hours ago")]})
        self.assertFalse([j for j in jobs if j["title"] == "Manager"])

    def test_slow_search_phases_do_not_use_up_the_description_allowance(self):
        import time
        real_clock, real_main, clock = time.monotonic, pipeline.main, [0.0]

        def main():
            fake = linkedin.search

            def costly(*a, **k):  # every search costs 20 minutes of clock time, far beyond the description allowance
                clock[0] += 1200
                return fake(*a, **k)
            linkedin.search = costly
            return real_main()
        time.monotonic, pipeline.main = (lambda: clock[0]), main
        try:
            avp = self.card("71", "VP - Data Analytics", "Barclays", "Noida, Uttar Pradesh, India", "3 hours ago")
            jobs, status = self.run_scan({"id:Barclays": [avp]}, argv=("--max-details", "20", "--linkedin-minutes", "1000000"))
        finally:
            time.monotonic, pipeline.main = real_clock, real_main
        self.assertEqual(status["sources"]["linkedin"]["details"]["read"], 1)
        self.assertGreater(jobs[0]["score"]["skills"], 0)

    def test_rescore_keeps_the_scan_record(self):
        avp = self.card("81", "VP - Data Analytics", "Barclays", "Noida, Uttar Pradesh, India", "3 hours ago")
        _, before = self.run_scan({"id:Barclays": [avp]})
        self.assertGreater(before["funnel"]["observations"], 0)
        before["sources"]["linkedin"].update(requests=195, aborted=True)
        common.save_json(pipeline.DATA / "status.json", before)
        sys.argv = ["pipeline", "--rescore"]
        pipeline.main()
        after = json.loads((Path(os.environ["CRJS_DATA_DIR"]) / "status.json").read_text())
        self.assertEqual(after["funnel"]["observations"], before["funnel"]["observations"])
        self.assertEqual(after["sources"]["linkedin"], before["sources"]["linkedin"])
        self.assertEqual(len(after["queries"]), len(before["queries"]))

    def test_recent_title_only_role_is_read_on_the_next_scan(self):
        avp = self.card("91", "VP - Data Analytics", "Barclays", "Noida, Uttar Pradesh, India", "3 hours ago")
        jobs, _ = self.run_scan({"id:Barclays": [avp]}, argv=("--max-details", "0"))
        self.assertTrue(jobs[0]["score"]["title_only"])
        jobs, status = self.run_scan({})  # the listing is not returned again, but it is still recent
        self.assertFalse(jobs[0]["score"]["title_only"])
        self.assertEqual(status["sources"]["linkedin"]["details"]["read"], 1)

    def test_ats_only_role_is_flagged(self):
        jobs, _ = self.run_scan({}, ats_rows={"genpact": [{"company": "Genpact", "title": "Senior Manager - Analytics", "location": "Gurugram",
                                                         "url": "https://genpact.example/1", "job_id": "G1", "platform": "workday", "posted_text": "Posted Today", "description": RICH}]})
        self.assertEqual(len(jobs), 1)
        self.assertTrue(jobs[0]["ats_only"])
        self.assertEqual(jobs[0]["precision"], "day")

    def test_newly_seen_old_or_undated_ats_jobs_are_not_fresh(self):
        rows = [{"company": "Genpact", "title": f"Senior Manager - Analytics {i}",
                 "location": "Gurugram", "url": f"https://genpact.example/{i}", "job_id": f"OLD{i}",
                 "platform": "workday", "description": RICH, **stamp}
                for i, stamp in enumerate(({"posted_iso": "2020-01-01T00:00:00Z"}, {}))]
        _, status = self.run_scan({}, ats_rows={"genpact": rows})
        self.assertEqual(status["funnel"]["qualified_primary"], 0)
        self.assertEqual(status["funnel"]["qualified_secondary"], 0)
        digest = json.loads((Path(os.environ["CRJS_DATA_DIR"]) / "digest.json").read_text())
        self.assertEqual(digest["ids"], [])

    def test_norm_url_strips_tracking_and_linkedin_query(self):
        self.assertEqual(
            common.norm_url("https://www.linkedin.com/jobs/view/4496050643/?trk=public_jobs&refId=abc&position=3&pageNum=1#details"),
            "https://www.linkedin.com/jobs/view/4496050643",
        )
        self.assertEqual(
            common.norm_url("https://www.mongodb.com/careers/job/?utm_source=li&gh_jid=8328780&currentPage=2#top"),
            "https://www.mongodb.com/careers/job?gh_jid=8328780",
        )
        self.assertEqual(common.norm_url(""), "")

    def test_multi_city_and_duplicate_url_dedup_preserves_alt_ids(self):
        def make_scan():
            s = pipeline.Scan(argparse.Namespace(
                init=False, rescore=False, max_queries=0, max_details=0, no_secondary=True,
                linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
                employer_start=0, employer_end=None, skill_start=0, skill_end=None,
                linkedin_shard_out=None, linkedin_shards_in=None,
            ))
            return s

        import argparse
        scan = make_scan()
        scan.archive["jobs"] = {
            "id-older": {
                "id": "id-older", "title": "VP - Data Analytics", "company": "Barclays",
                "location": "Hyderabad, Telangana, India", "first_seen": "2026-12-20T01:00:00Z",
                "last_seen": "2026-12-20T01:00:00Z", "assume_india": True,
                "excerpt": "Short excerpt", "desc_chars": 100,
                "skill_hits": {"sas": ["SAS"], "core_stack": ["SQL"], "bi_domain": []},
                "sources": {"linkedin:100": {"platform": "linkedin", "job_id": "100", "url": "https://www.linkedin.com/jobs/view/100/?trk=a", "posted_at": "2026-12-20T00:00:00Z", "precision": "hour", "via": ["S01"]}},
            },
            "id-city2": {
                "id": "id-city2", "title": "VP - Data Analytics", "company": "Barclays",
                "location": "Mumbai, Maharashtra, India", "first_seen": "2026-12-21T01:00:00Z",
                "last_seen": "2026-12-21T01:00:00Z", "assume_india": True,
                "excerpt": "Much longer description covering Python and Advanced Excel dashboards and KPI modeling for executive leadership." * 3,
                "desc_chars": 500,
                "skill_hits": {"sas": [], "core_stack": ["Python", "Advanced Excel"], "bi_domain": ["Tableau"]},
                "sources": {"linkedin:101": {"platform": "linkedin", "job_id": "101", "url": "https://www.linkedin.com/jobs/view/101", "posted_at": "2026-12-20T06:00:00Z", "precision": "hour", "via": ["S02"]}},
            },
            "id-dupurl": {
                "id": "id-dupurl", "title": "VP Data Analytics - India", "company": "Barclays",
                "location": "Bengaluru, Karnataka, India", "first_seen": "2026-12-22T01:00:00Z",
                "last_seen": "2026-12-22T01:00:00Z", "assume_india": True,
                "sources": {"linkedin:100-alt": {"platform": "linkedin", "job_id": "100-alt", "url": "https://www.linkedin.com/jobs/view/100?utm_source=x#top", "posted_at": "2026-12-20T00:00:00Z", "precision": "hour", "via": ["C06"]}},
            },
        }
        scan.touched = {"id-city2", "id-dupurl"}
        scan.dedup_archive()
        self.assertEqual(list(scan.archive["jobs"].keys()), ["id-older"])
        merged = scan.archive["jobs"]["id-older"]
        self.assertEqual(set(merged["alt_ids"]), {"id-city2", "id-dupurl"})
        self.assertEqual(scan.touched, {"id-older"})
        self.assertEqual(set(merged["skill_hits"]["core_stack"]), {"SQL", "Python", "Advanced Excel"})
        self.assertEqual(merged["skill_hits"]["sas"], ["SAS"])
        self.assertEqual(merged["desc_chars"], 500)
        place = scan.scorer.locate(merged["locations"], True)
        self.assertEqual(set(place["cities"]), {"Mumbai", "Bengaluru", "Hyderabad"})
        self.assertIn(place["city"], {"Mumbai", "Bengaluru"})

    def test_generic_title_dedup_collapses_identical_desc_keeps_distinct(self):
        import argparse
        scan = pipeline.Scan(argparse.Namespace(
            init=False, rescore=False, max_queries=0, max_details=0, no_secondary=True,
            linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
            employer_start=0, employer_end=None, skill_start=0, skill_end=None,
            linkedin_shard_out=None, linkedin_shards_in=None,
        ))
        same_desc = "Lead enterprise analytics and regulatory reporting teams across global banking divisions using SAS, Python, SQL, and Advanced Excel."
        diff_desc = "Manage consumer card acquisitions modeling and marketing attribution dashboards with SQL, Tableau, and Power Query across India hubs."
        scan.archive["jobs"] = {
            "g1": {
                "id": "g1", "title": "Manager", "company": "Barclays", "generic_candidate": True,
                "location": "Mumbai, India", "first_seen": "2026-12-20T01:00:00Z", "last_seen": "2026-12-20T01:00:00Z",
                "excerpt": same_desc, "desc_chars": len(same_desc),
                "sources": {"linkedin:g1": {"platform": "linkedin", "job_id": "g1", "url": "https://www.linkedin.com/jobs/view/9001", "posted_at": "2026-12-20T00:00:00Z", "precision": "hour", "via": []}},
            },
            "g2": {
                "id": "g2", "title": "Manager", "company": "Barclays", "generic_candidate": True,
                "location": "Pune, India", "first_seen": "2026-12-21T01:00:00Z", "last_seen": "2026-12-21T01:00:00Z",
                "excerpt": same_desc, "desc_chars": len(same_desc),
                "sources": {"linkedin:g2": {"platform": "linkedin", "job_id": "g2", "url": "https://www.linkedin.com/jobs/view/9002", "posted_at": "2026-12-21T00:00:00Z", "precision": "hour", "via": []}},
            },
            "g3": {
                "id": "g3", "title": "Manager", "company": "Barclays", "generic_candidate": True,
                "location": "Chennai, India", "first_seen": "2026-12-21T02:00:00Z", "last_seen": "2026-12-21T02:00:00Z",
                "excerpt": diff_desc, "desc_chars": len(diff_desc),
                "sources": {"linkedin:g3": {"platform": "linkedin", "job_id": "g3", "url": "https://www.linkedin.com/jobs/view/9003", "posted_at": "2026-12-21T02:00:00Z", "precision": "hour", "via": []}},
            },
            "g4": {
                "id": "g4", "title": "Manager", "company": "Barclays", "generic_candidate": True,
                "location": "Hyderabad, India", "first_seen": "2026-12-21T03:00:00Z", "last_seen": "2026-12-21T03:00:00Z",
                "excerpt": "", "desc_chars": 0,
                "sources": {"linkedin:g4": {"platform": "linkedin", "job_id": "g4", "url": "https://www.linkedin.com/jobs/view/9004", "posted_at": "2026-12-21T03:00:00Z", "precision": "hour", "via": []}},
            },
            "g5": {
                "id": "g5", "title": "Manager", "company": "Barclays", "generic_candidate": True,
                "location": "Noida, India", "first_seen": "2026-12-21T04:00:00Z", "last_seen": "2026-12-21T04:00:00Z",
                "excerpt": "", "desc_chars": 0,
                "sources": {"linkedin:g5": {"platform": "linkedin", "job_id": "g5", "url": "https://www.linkedin.com/jobs/view/9005", "posted_at": "2026-12-21T04:00:00Z", "precision": "hour", "via": []}},
            },
        }
        scan.dedup_archive()
        self.assertEqual(set(scan.archive["jobs"].keys()), {"g1", "g3", "g4", "g5"})
        self.assertEqual(scan.archive["jobs"]["g1"]["alt_ids"], ["g2"])

    def test_boilerplate_and_specific_titles_do_not_falsely_merge(self):
        import argparse
        scan = pipeline.Scan(argparse.Namespace(
            init=False, rescore=False, max_queries=0, max_details=0, no_secondary=True,
            linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
            employer_start=0, employer_end=None, skill_start=0, skill_end=None,
            linkedin_shard_out=None, linkedin_shards_in=None,
        ))
        bp = ("About Us: At Example Bank we are guided by a common purpose to help make financial lives better through the power of every connection and responsible growth across global teams every day. " * 2)
        scan.archive["jobs"] = {
            "hs1": {
                "id": "hs1", "title": "GFO - ALCM Manager", "company": "HSBC", "generic_candidate": True,
                "location": "Chennai, India", "first_seen": "2026-12-20T01:00:00Z", "last_seen": "2026-12-20T01:00:00Z",
                "excerpt": bp, "desc_chars": len(bp),
                "sources": {"linkedin:hs1": {"platform": "linkedin", "job_id": "hs1", "url": "https://www.linkedin.com/jobs/view/8001", "posted_at": "2026-12-20T00:00:00Z", "precision": "hour", "via": []}},
            },
            "hs2": {
                "id": "hs2", "title": "Payment Transparency Assurance Test Analyst", "company": "HSBC", "generic_candidate": True,
                "location": "Hyderabad, India", "first_seen": "2026-12-20T02:00:00Z", "last_seen": "2026-12-20T02:00:00Z",
                "excerpt": bp, "desc_chars": len(bp),
                "sources": {"linkedin:hs2": {"platform": "linkedin", "job_id": "hs2", "url": "https://www.linkedin.com/jobs/view/8002", "posted_at": "2026-12-20T02:00:00Z", "precision": "hour", "via": []}},
            },
            "boa1": {
                "id": "boa1", "title": "Manager", "company": "Bank of America", "generic_candidate": True,
                "location": "Mumbai, India", "first_seen": "2026-12-20T01:00:00Z", "last_seen": "2026-12-20T01:00:00Z",
                "excerpt": bp, "desc_chars": len(bp),
                "sources": {"linkedin:b1": {"platform": "linkedin", "job_id": "b1", "url": "https://www.linkedin.com/jobs/view/8011", "posted_at": "2026-12-20T00:00:00Z", "precision": "hour", "via": []}},
            },
            "boa2": {
                "id": "boa2", "title": "Manager", "company": "Bank of America", "generic_candidate": True,
                "location": "Chennai, India", "first_seen": "2026-12-20T02:00:00Z", "last_seen": "2026-12-20T02:00:00Z",
                "excerpt": bp, "desc_chars": len(bp),
                "sources": {"linkedin:b2": {"platform": "linkedin", "job_id": "b2", "url": "https://www.linkedin.com/jobs/view/8012", "posted_at": "2026-12-20T02:00:00Z", "precision": "hour", "via": []}},
            },
            "boa3": {
                "id": "boa3", "title": "Senior Manager", "company": "Bank of America", "generic_candidate": True,
                "location": "Hyderabad, India", "first_seen": "2026-12-20T03:00:00Z", "last_seen": "2026-12-20T03:00:00Z",
                "excerpt": bp, "desc_chars": len(bp),
                "sources": {"linkedin:b3": {"platform": "linkedin", "job_id": "b3", "url": "https://www.linkedin.com/jobs/view/8013", "posted_at": "2026-12-20T03:00:00Z", "precision": "hour", "via": []}},
            },
        }
        scan.dedup_archive()
        self.assertEqual(set(scan.archive["jobs"].keys()), {"hs1", "hs2", "boa1", "boa2", "boa3"})

    def test_linkedin_repost_keeps_earliest_date_and_flags_reposted(self):
        # Old posting (60h ago) reposted recently (2h ago) -> earliest LinkedIn date must win
        old = self.card("r1", "VP - Data Analytics", "Barclays", "Mumbai, India", "60 hours ago")
        new = self.card("r2", "VP - Data Analytics", "Barclays", "Pune, India", "2 hours ago")
        jobs, status = self.run_scan({"id:Barclays": [old, new]}, argv=("--max-details", "20", "--no-secondary"))
        self.assertEqual(len(jobs), 1)
        j = jobs[0]
        self.assertTrue(j["reposted"])
        self.assertEqual(j["posted_source"], "linkedin")
        self.assertEqual(j["original_posted_at"], j["posted_at"])
        self.assertGreater(common.age_hours(common.parse_iso(j["posted_at"])), 50)
        self.assertEqual(status["funnel"]["qualified_primary"], 0)
        self.assertIn("Mumbai", j["cities"])
        self.assertIn("Pune", j["cities"])

    def test_old_ats_reposted_on_linkedin_flagged_with_original_posted_at(self):
        from scanner import digest
        old_ats_iso = common.iso(common.now_utc() - timedelta(days=20))
        fresh_li = self.card("li-new", "VP - Data Analytics", "Barclays", "Bengaluru, India", "3 hours ago")
        jobs, _ = self.run_scan(
            {"id:Barclays": [fresh_li]},
            ats_rows={"barclays": [{
                "company": "Barclays", "title": "VP - Data Analytics", "location": "Bengaluru",
                "url": "https://barclays.wd3.myworkdayjobs.com/job/1", "job_id": "WD1",
                "platform": "workday", "posted_iso": old_ats_iso, "description": RICH,
            }]},
            argv=("--max-details", "20", "--no-secondary"),
        )
        self.assertEqual(len(jobs), 1)
        j = jobs[0]
        self.assertTrue(j["reposted"])
        self.assertEqual(j["original_posted_at"], old_ats_iso)

        # Verify digest deduplicates by role_key and ranks non-reposted ahead of reposted
        now = common.now_utc()
        fresh_iso = common.iso(now - timedelta(hours=2))
        sample_jobs = [
            {**j, "id": "repost-hi", "role_key": "barclays|vp data analytics", "reposted": True, "posted_at": fresh_iso,
             "score": {"total": 98}, "excluded": None, "closed": False},
            {**j, "id": "fresh-mid", "role_key": "citi|director analytics", "reposted": False, "posted_at": fresh_iso,
             "score": {"total": 82}, "excluded": None, "closed": False},
            {**j, "id": "fresh-dup", "role_key": "citi|director analytics", "reposted": False, "posted_at": fresh_iso,
             "score": {"total": 80}, "excluded": None, "closed": False},
        ]
        st = {"finished": common.iso(now), "sources": {"linkedin": {}, "ats": {}, "naukri": {}}}
        digest.write_digest(sample_jobs, st, SCORING, now)
        dig = json.loads((Path(os.environ["CRJS_DATA_DIR"]) / "digest.json").read_text())
        self.assertEqual(dig["ids"], ["fresh-mid", "repost-hi"])

    def test_is_india_or_global_remote_accepts_global_rejects_us_uk_eu(self):
        for good in ("Remote - Global", "Remote - APAC", "Anywhere in the World", "Bengaluru, India", "India - Remote", "Distributed"):
            with self.subTest(good=good):
                self.assertIn(ats.is_india_or_global_remote(good), ("india", "remote_global"))
        for bad in ("Remote - US", "Ontario - Remote", "London, UK (Remote)", "Remote - EMEA", "San Francisco, CA", "Germany (Remote)"):
            with self.subTest(bad=bad):
                self.assertIsNone(ats.is_india_or_global_remote(bad))

    def test_remote_feeds_himalayas_and_wwr_parsing(self):
        from scanner import remote_feeds

        hi_payload = {"jobs": [
            {"guid": "h1", "title": "Insights & Analytics Manager", "companyName": "Maker Lab",
             "locationRestrictions": ["India"], "pubDate": 1798000000,
             "applicationLink": "https://himalayas.app/jobs/h1", "seniority": ["Manager"],
             "description": "<p>8+ years experience with SAS, Python, SQL, and Advanced Excel.</p>"},
            {"guid": "h2", "title": "Director of Data Analytics", "companyName": "GlobalCo",
             "locationRestrictions": [], "pubDate": 1798000000,
             "applicationLink": "https://himalayas.app/jobs/h2", "seniority": ["Director"],
             "description": "<p>10+ years leading analytics.</p>"},
            {"guid": "h3", "title": "Director of Data Analytics", "companyName": "USOnlyCo",
             "locationRestrictions": ["United States"], "pubDate": 1798000000,
             "applicationLink": "https://himalayas.app/jobs/h3", "description": "<p>US only</p>"},
        ]}
        wwr_xml = """<rss><channel>
          <item><title>Acme: Head of Analytics</title><region>Anywhere in the World</region>
          <link>https://weworkremotely.com/j/1</link><pubDate>Thu, 24 Dec 2026 08:00:00 +0000</pubDate>
          <description>&lt;p&gt;10+ years Python SQL SAS Excel&lt;/p&gt;</description></item>
          <item><title>USCorp: Head of Analytics</title><region>USA Only</region>
          <link>https://weworkremotely.com/j/2</link><pubDate>Thu, 24 Dec 2026 08:00:00 +0000</pubDate>
          <description>&lt;p&gt;US only&lt;/p&gt;</description></item>
        </channel></rss>"""

        class FakeHttp:
            def get(self, url, **kw):
                if "himalayas" in url:
                    return AtsTests.FakeResp(hi_payload)
                r = AtsTests.FakeResp({}, 200)
                r.text = wwr_xml
                return r

        hi_rows, hi_st = remote_feeds.himalayas(FakeHttp(), {"name": "Himalayas"}, {"queries": [{"q": "analytics"}], "pages": 1}, [], {}, common.Budget(30))
        self.assertEqual(hi_st, "ok")
        self.assertEqual([r["company"] for r in hi_rows], ["Maker Lab", "GlobalCo"])
        self.assertTrue(all(r["work_mode"] == "remote" for r in hi_rows))
        self.assertIn("SAS", hi_rows[0]["description"])

        wwr_rows, wwr_st = remote_feeds.weworkremotely(FakeHttp(), {"name": "WWR"}, {}, [], {}, common.Budget(30))
        self.assertEqual(wwr_st, "ok")
        self.assertEqual([r["company"] for r in wwr_rows], ["Acme"])
        self.assertEqual(wwr_rows[0]["work_mode"], "remote")

    def test_workday_html_waf_does_not_crash_json(self):
        class HtmlResp:
            status_code = 200
            def json(self):
                raise ValueError("Expecting value: line 1 column 1")

        class FakeHttp:
            def post(self, *a, **k):
                return HtmlResp()

        emp = {"name": "WafCo", "ats": {"type": "workday", "host": "waf.wd5.myworkdayjobs.com", "site": "Ext"}}
        rows, st = ats.scan_employer(FakeHttp(), emp, ["analyst"], {"max_pages": 1}, common.Budget(30))
        self.assertEqual((rows, st["state"]), ([], "throttled"))

    def test_enrich_reads_unread_analyst_level_roles(self):
        import argparse
        scan = pipeline.Scan(argparse.Namespace(
            init=False, rescore=False, max_queries=0, max_details=10, no_secondary=True,
            linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
            employer_start=0, employer_end=None, skill_start=0, skill_end=None,
            ats_mode="all", ats_start=0, ats_end=None, ats_shard_out=None, ats_shards_in=None,
            linkedin_shard_out=None, linkedin_shards_in=None,
        ))
        now_iso = common.iso(common.now_utc())
        scan.archive["jobs"]["sda1"] = {
            "id": "sda1", "title": "Senior Data Analyst", "company": "Barclays",
            "location": "Bengaluru, India", "assume_india": True, "first_seen": now_iso, "last_seen": now_iso,
            "sources": {"linkedin:500": {"platform": "linkedin", "job_id": "500", "url": "https://www.linkedin.com/jobs/view/500", "posted_at": now_iso, "precision": "hour", "via": ["S01"]}},
        }
        scan.touched = {"sda1"}
        orig_fetch = linkedin.fetch_detail
        linkedin.fetch_detail = lambda http, jid: {"description": RICH, "applicants_n": 10}
        try:
            detail = scan.enrich(common.Budget(30))
        finally:
            linkedin.fetch_detail = orig_fetch
        self.assertEqual(detail["read"], 1)
        sc = scan.scorer.score(dict(scan.archive["jobs"]["sda1"]), 1)
        self.assertIsNone(sc["excluded"])
        self.assertEqual(sc["exp_years"]["min"], 10)

    def test_ats_shard_roundtrip(self):
        import argparse
        with tempfile.TemporaryDirectory() as tmp:
            shard_path = Path(tmp) / "ats-shard-1.json"
            s1 = pipeline.Scan(argparse.Namespace(
                init=False, rescore=False, max_queries=0, max_details=0, no_secondary=True,
                linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
                employer_start=0, employer_end=None, skill_start=0, skill_end=None,
                ats_mode="non_workday", ats_start=0, ats_end=1, ats_shard_out=shard_path, ats_shards_in=None,
                linkedin_shard_out=None, linkedin_shards_in=None,
            ))
            now_dt = common.now_utc()
            s1.ats_status["remote-himalayas"] = {"state": "ok", "returned": 1, "name": "Himalayas (Remote)", "type": "himalayas"}
            s1.observe(
                {"company": "GlobalCo", "title": "Director, Data Analytics", "location": "Remote - Worldwide",
                 "url": "https://himalayas.app/jobs/g1", "job_id": "g1", "platform": "himalayas", "description": RICH},
                now_dt, (now_dt, now_dt, now_dt, "hour"), "ats:remote-himalayas", assume_india=True, work_mode="remote",
            )
            s1.write_ats_shard(shard_path)

            s2 = pipeline.Scan(argparse.Namespace(
                init=False, rescore=False, max_queries=0, max_details=0, no_secondary=True,
                linkedin_minutes=1, detail_minutes=1, ats_minutes=1,
                employer_start=0, employer_end=None, skill_start=0, skill_end=None,
                ats_mode="all", ats_start=0, ats_end=None, ats_shard_out=None, ats_shards_in=tmp,
                linkedin_shard_out=None, linkedin_shards_in=None,
            ))
            s2.read_ats_shards(tmp)
            self.assertEqual(s2.ats_status["remote-himalayas"]["state"], "ok")
            self.assertEqual(len(s2.observations), 1)
            self.assertEqual(s2.observations[0]["work_mode"], "remote")


if __name__ == "__main__":
    unittest.main()
