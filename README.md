# Analytical Dashboard v2.1

A free, self-refreshing dashboard for senior & leadership analytical roles in India (**8+ years experience**, prioritizing **VP, SVP, Director, Head, Principal, AVP, Associate Director, and Senior Manager** designations). A GitHub Actions workflow runs the search every four hours and on demand, scores every role with strict priority for **SAS**, **Python**, **SQL**, and **Advanced Excel**, and publishes a static dashboard on GitHub Pages. No paid API, server or AI model is involved in a refresh.

**Dashboard:** https://sup-gaurav.github.io/analytical-dashboard/

## What it does

Each scan follows a six-phase pipeline:

| Phase | What runs | Source |
| --- | --- | --- |
| 1 | One query per target employer, restricted to that employer with LinkedIn's company filter: `"data analyst" OR "business analyst" OR "analytics" OR "BI analyst" OR "reporting analyst" OR "insights analyst" OR "decision analytics" OR "SAS"`, India, last 30 hours, up to 5 pages. Company ids are cached for 30 days; an employer LinkedIn cannot identify falls back to `"<Company>" AND (...)` | LinkedIn public job search |
| 2 | 15 analytical skill & role queries across core analytical roles, priority tech stack, and specialized analytics, India, last 30 hours, up to 8 pages | LinkedIn public job search |
| 2b | Phases 1 and 2 again over 72 hours, only when fewer than 10 roles cleared the threshold in 30 hours after their descriptions were read | LinkedIn public job search |
| 3 | One probe. Naukri asks automated clients for an interactive check, so the scanner records that and stops; the dashboard provides one-click "posted today" searches instead | Naukri.com |
| 4 | Public job feeds for employers that expose one, searched for analytical terms and filtered to India | Workday, Oracle HCM, Greenhouse, Lever, SmartRecruiters, Ashby, Eightfold, Phenom, SuccessFactors, Amazon Jobs |
| 5 | Cross-platform deduplication on employer + normalised title + city; LinkedIn is the source of truth for posting time. Descriptions, applicant counts and apply links are read for the most promising unread roles | LinkedIn job pages |
| 6 | Scoring, tiering, top-10 digest, publication | — |

Failed, capped, rate-limited or blocked sources are recorded as coverage gaps and shown on the Coverage tab. They are never reported as zero vacancies.

## Scoring formula

```
FINAL_SCORE = min(cap, max(0, role fit (0-28) + skills match (0-25) + employer tier (0-12)
                              + seniority (0-20) + location (0-5) - coding penalty (0-28))
                       + freshness (0-10))
```

| Band | Score |
| --- | --- |
| Tier 1 | 90-100 |
| Tier 2 | 75-89 |
| Tier 3 | 60-74 |
| Filtered out | below 60 |

- **Experience & Seniority Filter:** Roles requiring fewer than **8 years** of experience are filtered out (`low_experience`). Analyst, Senior Analyst, Associate, and ungraded titles are approved **only** when the posting explicitly requires **8+ years** (`analyst_level`), and remain capped at Tier 3 (`<= 74`). Only **VP / Director / Head** (`20 pts`) and **AVP / Associate Director** (`17 pts`) can reach Tier 1 (`90–100`), ahead of **Senior Manager / Lead** (`14 pts`, cap `89`) and **Manager / Senior Consultant** (`10 pts`, cap `84`).
- **Highest Priority Tool:** **SAS** receives the single highest tool weight (+10 points).
- **Core Stack:** **Python** (+5), **SQL** (+5), and **Advanced Excel** (+5, matching `Advanced Excel`, `Excel`, `VBA`, `Macros`, `Pivot Tables`, `Power Query`). Jobs combining **SAS + Python + SQL + Advanced Excel** reach the full 25/25 skills score and rank at the top.
- **Other Coding Languages (Penalty):** Mentions of non-core coding languages (**Java, C++, C#, JavaScript, TypeScript, Go, Rust, Ruby, PHP, Swift, Kotlin, Scala, Perl, MATLAB, or R**) deduct 7 points each (up to −28) using word-boundary regexes to avoid false positives.
- **Transparency:** The dashboard displays matched priority tools (`SAS`, `Python`, `SQL`, `Advanced Excel`) and any penalized languages directly on job cards, table rows, and the detail drawer.

## Running locally

```bash
pip install -r requirements.txt
python -m unittest discover -s tests        # offline
python -m scanner.pipeline --rescore        # re-apply scoring, no network
python -m scanner.pipeline --max-queries 2  # small live smoke test
python -m scanner.pipeline                  # full scan
python -m http.server --directory site      # view the dashboard
```
