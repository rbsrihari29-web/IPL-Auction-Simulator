"""
Historical IPL Dataset Builder (2008–2026)

Builds a validated, provenance-tracked dataset from:
1. Cached Wikipedia IPL auction & personnel changes pages (2008–2026),
   including Retained, Released, Traded, Draft, Sold/Unsold Auction, and Replacement tables.
2. Public 2022 & 2024 full auction CSVs (sold + unsold).
3. Cricsheet official IPL ball-by-ball match archive (2008–2024+) strictly resolved
   through a canonical name & initial-matching registry (zero abbreviated duplicates).

Outputs: src/data/generated/historical-ipl-dataset.json
"""

from __future__ import annotations

import csv
import datetime
import json
import os
import re
import sys
import zipfile
from collections import defaultdict
from typing import Any, Dict, List, Optional, Set, Tuple

if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8")

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT_DIR, "scripts", ".cache")
OUT_PATH = os.path.join(ROOT_DIR, "src", "data", "generated", "historical-ipl-dataset.json")
CRICSHEET_ZIP = os.path.join(
    os.path.dirname(ROOT_DIR), "ipl-auction-analytics", "backend", "data", "ipl_json.zip"
)

# Historical average INR per USD for 2008–2013 auctions settled in USD
USD_TO_INR_RATE = {
    2008: 40.0,
    2009: 48.0,
    2010: 46.0,
    2011: 45.0,
    2012: 50.0,
    2013: 54.0,
}

COUNTRY_ALIASES = {
    "ind": "India",
    "india": "India",
    "aus": "Australia",
    "australia": "Australia",
    "eng": "England",
    "england": "England",
    "gbr": "England",
    "sa": "South Africa",
    "rsa": "South Africa",
    "zaf": "South Africa",
    "south africa": "South Africa",
    "nz": "New Zealand",
    "nzl": "New Zealand",
    "new zealand": "New Zealand",
    "wi": "West Indies",
    "win": "West Indies",
    "west indies": "West Indies",
    "tto": "West Indies",
    "jam": "West Indies",
    "brb": "West Indies",
    "guy": "West Indies",
    "tri": "West Indies",
    "sl": "Sri Lanka",
    "lka": "Sri Lanka",
    "sri lanka": "Sri Lanka",
    "pak": "Pakistan",
    "pakistan": "Pakistan",
    "ban": "Bangladesh",
    "bgd": "Bangladesh",
    "bangladesh": "Bangladesh",
    "afg": "Afghanistan",
    "afghanistan": "Afghanistan",
    "zim": "Zimbabwe",
    "zimbabwe": "Zimbabwe",
    "ire": "Ireland",
    "ireland": "Ireland",
    "ned": "Netherlands",
    "netherlands": "Netherlands",
    "sco": "Scotland",
    "scotland": "Scotland",
    "nam": "Namibia",
    "namibia": "Namibia",
    "nep": "Nepal",
    "nepal": "Nepal",
    "uae": "UAE",
    "united arab emirates": "UAE",
    "usa": "USA",
    "united states": "USA",
    "sin": "Singapore",
    "sgp": "Singapore",
    "singapore": "Singapore",
    "can": "Canada",
    "canada": "Canada",
    "omn": "Oman",
    "oman": "Oman",
}

PLAYER_NAME_ALIASES = {
    "mahendra singh dhoni": "MS Dhoni",
    "m. s. dhoni": "MS Dhoni",
    "m s dhoni": "MS Dhoni",
    "ms dhoni": "MS Dhoni",
    "k. l. rahul": "KL Rahul",
    "kl rahul": "KL Rahul",
    "lokesh rahul": "KL Rahul",
    "ab de villiers": "AB de Villiers",
    "a. b. de villiers": "AB de Villiers",
    "jp duminy": "JP Duminy",
    "j. p. duminy": "JP Duminy",
    "dinesh karthik": "Dinesh Karthik",
    "kd karthik": "Dinesh Karthik",
    "surya kumar yadav": "Suryakumar Yadav",
    "suryakumar yadav": "Suryakumar Yadav",
    "yuvraj singh": "Yuvraj Singh",
    "zaheer khan": "Zaheer Khan",
    "zahir khan": "Zahir Khan",
    "mohammed shami": "Mohammed Shami",
    "mohammad shami": "Mohammed Shami",
    "mohammed siraj": "Mohammed Siraj",
    "mohammad siraj": "Mohammed Siraj",
    "mohammad kaif": "Mohammad Kaif",
    "mohammed kaif": "Mohammad Kaif",
    "ravichandran ashwin": "Ravichandran Ashwin",
    "r ashwin": "Ravichandran Ashwin",
    "r. ashwin": "Ravichandran Ashwin",
    "murgan ashwin": "Murugan Ashwin",
    "murugan ashwin": "Murugan Ashwin",
    "ravindra jadeja": "Ravindra Jadeja",
    "yuzvendra chahal": "Yuzvendra Chahal",
    "bhuvneshwar kumar": "Bhuvneshwar Kumar",
    "harbhajan singh": "Harbhajan Singh",
    "virender sehwag": "Virender Sehwag",
    "gautam gambhir": "Gautam Gambhir",
    "shikhar dhawan": "Shikhar Dhawan",
    "ajinkya rahane": "Ajinkya Rahane",
    "rohit sharma": "Rohit Sharma",
    "virat kohli": "Virat Kohli",
    "suresh raina": "Suresh Raina",
    "chris gayle": "Chris Gayle",
    "shane watson": "Shane Watson",
    "david warner": "David Warner",
    "faf du plessis": "Faf du Plessis",
    "francois du plessis": "Faf du Plessis",
    "kieron pollard": "Kieron Pollard",
    "lasith malinga": "Lasith Malinga",
    "sunil narine": "Sunil Narine",
    "andre russell": "Andre Russell",
    "rashid khan": "Rashid Khan",
    "jos buttler": "Jos Buttler",
    "pat cummins": "Pat Cummins",
    "patrick cummins": "Pat Cummins",
    "mitchell starc": "Mitchell Starc",
    "glenn maxwell": "Glenn Maxwell",
    "hardik pandya": "Hardik Pandya",
    "jasprit bumrah": "Jasprit Bumrah",
    "rishabh pant": "Rishabh Pant",
    "shreyas iyer": "Shreyas Iyer",
    "sanju samson": "Sanju Samson",
    "shubman gill": "Shubman Gill",
    "yashasvi jaiswal": "Yashasvi Jaiswal",
    "ishan kishan": "Ishan Kishan",
    "ruturaj gaikwad": "Ruturaj Gaikwad",
    "rinku singh": "Rinku Singh",
    "nitish rana": "Nitish Rana",
    "tim david": "Tim David",
    "venkatesh iyer": "Venkatesh Iyer",
    "arshdeep singh": "Arshdeep Singh",
    "varun chakravarthy": "Varun Chakravarthy",
    "varun chakaravarthy": "Varun Chakravarthy",
    "ashok dinda": "Ashok Dinda",
    "ashoke dinda": "Ashok Dinda",
    "axar patel": "Axar Patel",
    "akshar patel": "Axar Patel",
    "ankit rajpoot": "Ankit Rajpoot",
    "ankit singh rajpoot": "Ankit Rajpoot",
    "dan christian": "Daniel Christian",
    "daniel christian": "Daniel Christian",
    "morné morkel": "Morne Morkel",
    "morne morkel": "Morne Morkel",
    "moisés henriques": "Moises Henriques",
    "moises henriques": "Moises Henriques",
    "siddarth kaul": "Siddarth Kaul",
    "siddharth kaul": "Siddarth Kaul",
    "ranganath vinay kumar": "Vinay Kumar",
    "vinay kumar": "Vinay Kumar",
    "mohd. arshad khan": "Arshad Khan",
    "mohd arshad khan": "Arshad Khan",
    "tanay thyagarajann": "Tanay Thyagarajan",
    "vishwanath pratap singh": "Vishwanath Singh",
    "abhishekh sharma": "Abhishek Sharma",
    "abishek porel": "Abhishek Porel",
    "rasikh salam dar": "Rasikh Dar",
    "rasikh salam": "Rasikh Dar",
    "thissara perera": "Thisara Perera",
    "thisara perera": "Thisara Perera",
    "sai sudharsan": "Sai Sudharsan",
    "b sai sudharsan": "Sai Sudharsan",
    "b. sai sudharsan": "Sai Sudharsan",
    "vyshak vijaykumar": "Vijaykumar Vyshak",
    "vijaykumar vyshak": "Vijaykumar Vyshak",
    "prabhsimran singh": "Prabhsimran Singh",
    "simran singh": "Prabhsimran Singh",
    "digvesh rathi": "Digvesh Singh Rathi",
    "digvesh singh": "Digvesh Singh Rathi",
    "suyash sharma": "Suyash Sharma",
    "naman dhir": "Naman Dhir",
    "nitish kumar reddy": "Nitish Kumar Reddy",
    "k nitish kumar reddy": "Nitish Kumar Reddy",
    "vaibhav sooryavanshi": "Vaibhav Suryavanshi",
    "vaibhav suryavanshi": "Vaibhav Suryavanshi",
    "s badrinath": "Subramaniam Badrinath",
    "s. badrinath": "Subramaniam Badrinath",
    "subramaniam badrinath": "Subramaniam Badrinath",
    "r p singh": "RP Singh",
    "rp singh": "RP Singh",
    "v. v. s. laxman": "VVS Laxman",
    "vvs laxman": "VVS Laxman",
    "r jadeja": "Ravindra Jadeja",
    "jean-paul duminy": "JP Duminy",
    "ankit nagendra sharma": "Ankit Sharma",
    "lungisani ngidi": "Lungi Ngidi",
    "lungi ngidi": "Lungi Ngidi",
    "m. d. nidheesh": "MD Nidheesh",
    "md nidheesh": "MD Nidheesh",
    "thangarasu natarajan": "T Natarajan",
    "t natarajan": "T Natarajan",
    "t. natarajan": "T Natarajan",
    "prab simran singh": "Prabhsimran Singh",
    "monu kumar singh": "Monu Kumar",
    "monu singh": "Monu Kumar",
    "j suchith": "Jagadeesha Suchith",
    "jagadeesha suchith": "Jagadeesha Suchith",
    "k.m. asif": "KM Asif",
    "km asif": "KM Asif",
    "n. jagadeesan": "Narayan Jagadeesan",
    "n jagadeesan": "Narayan Jagadeesan",
    "narayan jagadeesan": "Narayan Jagadeesan",
    "aman hakim khan": "Aman Hakim Khan",
    "aman khan": "Aman Hakim Khan",
    "praveen dubey": "Pravin Dubey",
    "pravin dubey": "Pravin Dubey",
    "abhinav manohar sadarangani": "Abhinav Manohar",
    "abhinav sadarangani": "Abhinav Manohar",
    "abhinav manohar": "Abhinav Manohar",
    "r sai kishore": "Sai Kishore",
    "ravisrinivasan sai kishore": "Sai Kishore",
    "sai kishore": "Sai Kishore",
    "raj angad bawa": "Raj Angad Bawa",
    "raj bawa": "Raj Angad Bawa",
    "dushmanta chameera": "Dushmantha Chameera",
    "dushmantha chameera": "Dushmantha Chameera",
    "k gowtham": "Krishnappa Gowtham",
    "krishnappa gowtham": "Krishnappa Gowtham",
    "yashaswi jaiswal": "Yashasvi Jaiswal",
    "r samarth": "Ravikumar Samarth",
    "ravikumar samarth": "Ravikumar Samarth",
    "donavon ferreira": "Donovan Ferreira",
    "donovan ferreira": "Donovan Ferreira",
    "kunal rathore": "Kunal Singh Rathore",
    "shahbaz ahamad": "Shahbaz Ahmed",
    "syed khaleel ahmed": "Khaleel Ahmed",
    "philip salt": "Phil Salt",
    "joshua philippe": "Josh Philippe",
    "kona srikar bharat": "K. S. Bharat",
    "upendra singh yadav": "Upendra Yadav",
    "carlos brath15000000e": "Carlos Brathwaite",
    "mark adnair": "Mark Adair",
    "pathum nissaanka": "Pathum Nissanka",
    "shamrah brooks": "Shamarh Brooks",
    "jon russ jaggesar": "Jon-Russ Jaggesar",
    "kunal singh rathore": "Kunal Singh Rathore",
    "mujeeb rahman": "Mujeeb Ur Rahman",
    "mujeeb ur rahman": "Mujeeb Ur Rahman",
    "m siddharth": "Manimaran Siddharth",
    "manimaran siddharth": "Manimaran Siddharth",
    "allah mohammad ghazanfar": "Allah Ghazanfar",
    "allah ghazanfar": "Allah Ghazanfar",
}

# Explicit resolution for Cricsheet short names (2008-2017) -> Canonical Full Name
CRICSHEET_TO_FULL_NAME = {
    "A Ashish Reddy": "Ashish Reddy",
    "A Chandila": "Ajit Chandila",
    "A Choudhary": "Aniket Choudhary",
    "A Nel": "Andre Nel",
    "A Singh": "Amit Singh",
    "A Uniyal": "Amit Uniyal",
    "AA Bilakhia": "Azhar Bilakhia",
    "AA Jhunjhunwala": "Abhishek Jhunjhunwala",
    "AB Barath": "Adrian Barath",
    "AB Dinda": "Ashok Dinda",
    "AB de Villiers": "AB de Villiers",
    "AD Mascarenhas": "Dimitri Mascarenhas",
    "AG Murtaza": "Ali Murtaza",
    "AL Menaria": "Ashok Menaria",
    "AM Salvi": "Aavishkar Salvi",
    "AN Ghosh": "Arindam Ghosh",
    "AP Dole": "Aditya Dole",
    "AP Majumdar": "Anustup Majumdar",
    "AR Patel": "Axar Patel",
    "AS Rajpoot": "Ankit Rajpoot",
    "AS Yadav": "Amit Yadav",
    "AUK Pathan": "Asad Pathan",
    "B Kumar": "Bhuvneshwar Kumar",
    "B Sumanth": "Bodapati Sumanth",
    "BA Bhatt": "Bhargav Bhatt",
    "BB McCullum": "Brendon McCullum",
    "BB Samantray": "Biplab Samantray",
    "BJ Rohrer": "Ben Rohrer",
    "C Ganapathy": "Chandrasekar Ganapathy",
    "C Madan": "Chandan Madan",
    "C Nanda": "Chetanya Nanda",
    "CH Gayle": "Chris Gayle",
    "CK Kapugedera": "Chamara Kapugedera",
    "CM Gautam": "CM Gautam",
    "CRD Fernando": "Dilhara Fernando",
    "D du Preez": "Dillon du Preez",
    "DA Warner": "David Warner",
    "DJ Bravo": "Dwayne Bravo",
    "DJ Hooda": "Deepak Hooda",
    "DJ Muthuswami": "Domnic Joseph",
    "DM Bravo": "Darren Bravo",
    "DNT Zoysa": "Nuwan Zoysa",
    "DP Vijaykumar": "Paidikalva Vijaykumar",
    "DT Christian": "Daniel Christian",
    "F du Plessis": "Faf du Plessis",
    "FY Fazal": "Faiz Fazal",
    "GB Hogg": "Brad Hogg",
    "GH Vihari": "Hanuma Vihari",
    "GR Napier": "Graham Napier",
    "HH Pandya": "Hardik Pandya",
    "HM Amla": "Hashim Amla",
    "I Malhotra": "Ishan Malhotra",
    "J Syed Mohammad": "Syed Mohammad",
    "J Theron": "Rusty Theron",
    "JA Morkel": "Albie Morkel",
    "JH Kallis": "Jacques Kallis",
    "JJ Bumrah": "Jasprit Bumrah",
    "K Upadhyay": "Krishnakant Upadhyay",
    "KA Pollard": "Kieron Pollard",
    "KB Arun Karthik": "Arun Karthik",
    "KD Karthik": "Dinesh Karthik",
    "KL Rahul": "KL Rahul",
    "KP Appanna": "KP Appanna",
    "KV Sharma": "Karn Sharma",
    "L Ablish": "Love Ablish",
    "LA Carseldine": "Lee Carseldine",
    "LJ Wright": "Luke Wright",
    "LMP Simmons": "Lendl Simmons",
    "LPC Silva": "Chamara Silva",
    "M Ashwin": "Murugan Ashwin",
    "M Kaif": "Mohammad Kaif",
    "M Kartik": "Murali Kartik",
    "M Morkel": "Morne Morkel",
    "M Rawat": "Mahesh Rawat",
    "MB Parmar": "Mohnish Parmar",
    "MC Henriques": "Moises Henriques",
    "MD Mishra": "Mohnish Mishra",
    "MF Maharoof": "Farveez Maharoof",
    "MG Neser": "Michael Neser",
    "MM Sharma": "Mohit Sharma",
    "MN Samuels": "Marlon Samuels",
    "MN van Wyk": "Morne van Wyk",
    "MS Dhoni": "MS Dhoni",
    "Misbah-ul-Haq": "Misbah-ul-Haq",
    "N Saini": "Navdeep Saini",
    "ND Doshi": "Nayan Doshi",
    "PA Reddy": "Akshath Reddy",
    "PC Valthaty": "Paul Valthaty",
    "PJ Cummins": "Pat Cummins",
    "R Ashwin": "Ravichandran Ashwin",
    "R Ninan": "Ryan Ninan",
    "R Sharma": "Rahul Sharma",
    "R Vinay Kumar": "Vinay Kumar",
    "RA Jadeja": "Ravindra Jadeja",
    "RA Shaikh": "Rahil Shaikh",
    "RG Sharma": "Rohit Sharma",
    "RJ Quiney": "Rob Quiney",
    "RP Singh": "RP Singh",
    "RR Bhatkal": "Raju Bhatkal",
    "RS Gavaskar": "Rohan Gavaskar",
    "RS Sodhi": "Reetinder Singh Sodhi",
    "RV Gomez": "Raiphi Gomez",
    "RW Price": "Ray Price",
    "S Aravind": "Sreenath Aravind",
    "S Kaul": "Siddarth Kaul",
    "S Sreesanth": "Sreesanth",
    "S Sriram": "Sridharan Sriram",
    "S Vidyut": "Vidyut Sivaramakrishnan",
    "SA Yadav": "Suryakumar Yadav",
    "SB Wagh": "Shrikant Wagh",
    "SJ Srivastava": "Shalabh Srivastava",
    "SK Raina": "Suresh Raina",
    "SK Trivedi": "Siddharth Trivedi",
    "SL Malinga": "Lasith Malinga",
    "SM Harwood": "Shane Harwood",
    "SN Khan": "Sarfaraz Khan",
    "SP Narine": "Sunil Narine",
    "SR Tendulkar": "Sachin Tendulkar",
    "SR Watson": "Shane Watson",
    "SS Sarkar": "Sourav Sarkar",
    "SS Shaikh": "Shoaib Shaikh",
    "T Natarajan": "T Natarajan",
    "TP Sudhindra": "TP Sudhindra",
    "UA Birla": "Udit Birla",
    "UT Yadav": "Umesh Yadav",
    "V Kohli": "Virat Kohli",
    "V Pratap Singh": "Veer Pratap Singh",
    "VRV Singh": "VRV Singh",
    "VY Mahesh": "Yo Mahesh",
    "X Thalaivan Sargunam": "Thalaivan Sargunam",
    "Yuvraj Singh": "Yuvraj Singh",
    "Z Khan": "Zaheer Khan",
}

KNOWN_SINGLE_ERA_COUNTRIES = {
    "shane-bond": ("New Zealand", "Bowler"),
    "damien-martyn": ("Australia", "Batter"),
    "justin-kemp": ("South Africa", "All-Rounder"),
    "yusuf-abdulla": ("South Africa", "Bowler"),
    "thisara-perera": ("Sri Lanka", "All-Rounder"),
    "kemar-roach": ("West Indies", "Bowler"),
    "wayne-parnell": ("South Africa", "Bowler"),
    "tyron-henderson": ("South Africa", "All-Rounder"),
    "mortaza-mashrafe": ("Bangladesh", "Bowler"),
    "mashrafe-mortaza": ("Bangladesh", "Bowler"),
    "kyle-mills": ("New Zealand", "Bowler"),
    "jesse-ryder": ("New Zealand", "All-Rounder"),
    "ravi-bopara": ("England", "All-Rounder"),
    "owais-shah": ("England", "Batter"),
    "paul-collingwood": ("England", "All-Rounder"),
    "andrew-flintoff": ("England", "All-Rounder"),
    "kevin-pietersen": ("England", "Batter"),
    "shaun-tait": ("Australia", "Bowler"),
    "jp-duminy": ("South Africa", "All-Rounder"),
    "dwayne-smith": ("West Indies", "All-Rounder"),
    "jerome-taylor": ("West Indies", "Bowler"),
    "fidel-edwards": ("West Indies", "Bowler"),
    "moises-henriques": ("Australia", "All-Rounder"),
    "chris-lynn": ("Australia", "Batter"),
    "mitchell-johnson": ("Australia", "Bowler"),
    "christopher-barnwell": ("West Indies", "All-Rounder"),
    "dirk-nannes": ("Australia", "Bowler"),
    "brad-hodge": ("Australia", "Batter"),
    "dillon-du-preez": ("South Africa", "Bowler"),
    "andre-nel": ("South Africa", "Bowler"),
    "ray-price": ("Zimbabwe", "Bowler"),
    "shane-harwood": ("Australia", "Bowler"),
    "rob-quiney": ("Australia", "Batter"),
    "graham-napier": ("England", "All-Rounder"),
    "lee-carseldine": ("Australia", "All-Rounder"),
    "morne-van-wyk": ("South Africa", "Wicketkeeper"),
    "nuwan-zoysa": ("Sri Lanka", "Bowler"),
    "chamara-silva": ("Sri Lanka", "Batter"),
    "chamara-kapugedera": ("Sri Lanka", "Batter"),
    "farveez-maharoof": ("Sri Lanka", "All-Rounder"),
    "dilhara-fernando": ("Sri Lanka", "Bowler"),
    "dimitri-mascarenhas": ("England", "All-Rounder"),
    "luke-wright": ("England", "All-Rounder"),
    "rusty-theron": ("South Africa", "Bowler"),
    "ben-rohrer": ("Australia", "Batter"),
    "michael-neser": ("Australia", "All-Rounder"),
    "adrian-barath": ("West Indies", "Batter"),
    "darren-bravo": ("West Indies", "Batter"),
    "lendl-simmons": ("West Indies", "Batter"),
    "marlon-samuels": ("West Indies", "All-Rounder"),
    "misbah-ul-haq": ("Pakistan", "Batter"),
    "hashim-amla": ("South Africa", "Batter"),
    "taskin-ahmed": ("Bangladesh", "Bowler"),
    "shoriful-islam": ("Bangladesh", "Bowler"),
    "marnus-labuschagne": ("Australia", "Batter"),
    "usman-khawaja": ("Australia", "Batter"),
    "kusal-perera": ("Sri Lanka", "Wicketkeeper"),
    "niroshan-dickwella": ("Sri Lanka", "Wicketkeeper"),
    "josh-philippe": ("Australia", "Wicketkeeper"),
    "andre-fletcher": ("West Indies", "Wicketkeeper"),
    "ben-mcdermott": ("Australia", "Wicketkeeper"),
    "jayden-seales": ("West Indies", "Bowler"),
    "roston-chase": ("West Indies", "All-Rounder"),
    "paul-stirling": ("Ireland", "All-Rounder"),
    "qais-ahmad": ("Afghanistan", "Bowler"),
    "waqar-salamkheil": ("Afghanistan", "Bowler"),
    "zahir-khan": ("Afghanistan", "Bowler"),
    "hazratullah-zazai": ("Afghanistan", "Batter"),
    "saqib-mahmood": ("England", "Bowler"),
    "laurie-evans": ("England", "Batter"),
    "hayden-kerr": ("Australia", "All-Rounder"),
    "kennar-lewis": ("West Indies", "Wicketkeeper"),
    "jacob-lintott": ("England", "Bowler"),
    "tanveer-sangha": ("Australia", "Bowler"),
    "avishka-fernando": ("Sri Lanka", "Batter"),
    "pathum-nissanka": ("Sri Lanka", "Batter"),
    "shamarh-brooks": ("West Indies", "Batter"),
    "zubayr-hamza": ("South Africa", "Batter"),
    "kurtis-patterson": ("Australia", "Batter"),
    "hashmatullah-shahidi": ("Afghanistan", "Batter"),
    "gulbadin-naib": ("Afghanistan", "All-Rounder"),
    "neil-wagner": ("New Zealand", "Bowler"),
    "alex-ross": ("Australia", "Batter"),
    "adithya-ashok": ("New Zealand", "Bowler"),
    "curtis-campher": ("Ireland", "All-Rounder"),
    "craig-overton": ("England", "All-Rounder"),
    "samit-patel": ("England", "All-Rounder"),
    "darcy-short": ("Australia", "All-Rounder"),
    "jack-wildermuth": ("Australia", "All-Rounder"),
    "hamish-bennett": ("New Zealand", "Bowler"),
    "daryn-dupavillon": ("South Africa", "Bowler"),
    "hamid-hassan": ("Afghanistan", "Bowler"),
    "joel-paris": ("Australia", "Bowler"),
    "blair-tickner": ("New Zealand", "Bowler"),
    "jake-weatherald": ("Australia", "Batter"),
    "matt-kelly": ("Australia", "Bowler"),
    "mark-adair": ("Ireland", "All-Rounder"),
    "hilton-cartwright": ("Australia", "All-Rounder"),
    "gareth-delany": ("Ireland", "All-Rounder"),
    "danushka-gunatilaka": ("Sri Lanka", "Batter"),
    "anaru-kitchen": ("New Zealand", "All-Rounder"),
    "dhananjaya-lakshan": ("Sri Lanka", "All-Rounder"),
    "andile-phehlukwayo": ("South Africa", "All-Rounder"),
    "seekkuge-prasanna": ("Sri Lanka", "All-Rounder"),
    "raymon-reifer": ("West Indies", "All-Rounder"),
    "migael-pretorius": ("South Africa", "All-Rounder"),
    "ruben-trumpelmann": ("Namibia", "Bowler"),
    "brad-wheal": ("Scotland", "Bowler"),
    "nathan-mcandrew": ("Australia", "Bowler"),
    "ali-khan": ("USA", "Bowler"),
    "lewis-gregory": ("England", "All-Rounder"),
    "cam-fletcher": ("New Zealand", "Wicketkeeper"),
    "janneman-malan": ("South Africa", "Batter"),
    "todd-astle": ("New Zealand", "Bowler"),
    "akila-dhananjaya": ("Sri Lanka", "Bowler"),
    "hayden-walsh": ("West Indies", "Bowler"),
    "jon-russ-jaggesar": ("West Indies", "Bowler"),
    "jofra-archer": ("England", "Bowler"),
    "ben-duckett": ("England", "Batter"),
    "josh-inglis": ("Australia", "Wicketkeeper"),
    "jake-fraser-mcgurk": ("Australia", "Batter"),
    "william-salzmann": ("Australia", "All-Rounder"),
}

# Verified role corrections where raw Wikipedia/CSV tables misclassified well-known players
KNOWN_ROLE_OVERRIDES = {
    "shahbaz-ahmed": "All-Rounder",
    "nitish-kumar-reddy": "All-Rounder",
    "mahesh-pithiya": "Bowler",
    "bhagmender-lather": "All-Rounder",
    "darshan-misal": "All-Rounder",
    "william-salzmann": "All-Rounder",
    "sarfaraz-khan": "Batter",
    "jake-fraser-mcgurk": "Batter",
    "jofra-archer": "Bowler",
    "shivam-mavi": "Bowler",
    "vignesh-puthur": "Bowler",
    "akeal-hosein": "Bowler",
    "harshal-patel": "Bowler",
    "kyle-jamieson": "Bowler",
    "ben-duckett": "Batter",
}

KNOWN_BOWLER_STYLE_OVERRIDES = {
    "shahbaz-ahmed": "Spin",
    "mahesh-pithiya": "Spin",
    "vignesh-puthur": "Spin",
    "akeal-hosein": "Spin",
    "jofra-archer": "Fast",
    "shivam-mavi": "Fast",
    "harshal-patel": "Fast",
    "kyle-jamieson": "Fast",
    "taskin-ahmed": "Fast",
}

# Indian international players active before 2014 (so 2008-2013 signings/squads are accurately marked Capped)
EARLY_INDIAN_CAPPED = {
    "sachin-tendulkar", "sourav-ganguly", "rahul-dravid", "virender-sehwag",
    "yuvraj-singh", "ms-dhoni", "harbhajan-singh", "zaheer-khan", "anil-kumble",
    "vvs-laxman", "v-v-s-laxman", "gautam-gambhir", "ishant-sharma", "irfan-pathan",
    "yusuf-pathan", "rohit-sharma", "suresh-raina", "rp-singh", "sreesanth",
    "munaf-patel", "ajit-agarkar", "murali-kartik", "piyush-chawla", "robin-uthappa",
    "dinesh-karthik", "parthiv-patel", "mohammad-kaif", "ashish-nehra", "laxmipathy-balaji",
    "ramesh-powar", "joginder-sharma", "praveen-kumar", "amit-mishra", "pragyan-ojha",
    "s-badrinath", "subramaniam-badrinath", "wasim-jaffer", "akbar-ali", "aakash-chopra",
    "dinesh-mongia", "hemang-badani", "sridharan-sriram", "rohan-gavaskar", "reetinder-singh-sodhi",
    "venugopal-rao", "vr-singh", "vrv-singh", "r-p-singh", "shikhar-dhawan", "ravindra-jadeja",
    "virat-kohli", "ravichandran-ashwin", "ajinkya-rahane", "vinay-kumar", "wriddhiman-saha",
    "cheteshwar-pujara", "bhuvneshwar-kumar", "mohammed-shami", "umesh-yadav", "abhimanyu-mithun",
    "varun-aaron", "ashok-dinda", "manoj-tiwary", "saurabh-tiwary", "naman-ojha",
    "murali-vijay", "ambati-rayudu", "stuart-binny", "karn-sharma", "mohit-sharma",
    "jaydev-unadkat", "parvez-rasool", "axar-patel", "kedar-jadhav", "sanju-samson",
    "manish-pandey", "kl-rahul", "yuzvendra-chahal", "kuldeep-yadav", "jasprit-bumrah",
    "hardik-pandya", "rishabh-pant", "shreyas-iyer",
}

# Known uncapped players retained for 2025/2026 under IPL 2025-27 uncapped rule
UNCAPPED_RETENTIONS_2025_2026 = {
    (2025, "ms-dhoni"), (2025, "abhishek-porel"), (2025, "rahul-tewatia"),
    (2025, "shahrukh-khan"), (2025, "ramandeep-singh"), (2025, "harshit-rana"),
    (2025, "mohsin-khan"), (2025, "ayush-badoni"), (2025, "shashank-singh"),
    (2025, "prabhsimran-singh"), (2025, "sandeep-sharma"), (2025, "yash-dayal"),
    (2026, "ms-dhoni"), (2026, "anshul-kamboj"), (2026, "gurjapneet-singh"),
    (2026, "mukesh-choudhary"), (2026, "ramakrishna-ghosh"), (2026, "shreyas-gopal"),
    (2026, "sameer-rizvi"), (2026, "abhishek-porel"), (2026, "ashutosh-sharma"),
    (2026, "vipraj-nigam"), (2026, "tripurana-vijay"), (2026, "madhav-tiwari"),
    (2026, "rahul-tewatia"), (2026, "shahrukh-khan"), (2026, "nishant-sindhu"),
    (2026, "manav-suthar"), (2026, "kumar-kushagra"), (2026, "anuj-rawat"),
    (2026, "arshad-khan"), (2026, "gurnoor-brar"), (2026, "ramandeep-singh"),
    (2026, "angkrish-raghuvanshi"), (2026, "anukul-roy"), (2026, "vaibhav-arora"),
    (2026, "ayush-badoni"), (2026, "mohsin-khan"), (2026, "digvesh-singh-rathi"),
    (2026, "manimaran-siddharth"), (2026, "prince-yadav"), (2026, "akash-singh"),
    (2026, "naman-dhir"), (2026, "robin-minz"), (2026, "raghu-sharma"),
    (2026, "ashwani-kumar"), (2026, "raj-bawa"), (2026, "prabhsimran-singh"),
    (2026, "shashank-singh"), (2026, "nehal-wadhera"), (2026, "priyansh-arya"),
    (2026, "musheer-khan"), (2026, "suryansh-shedge"), (2026, "harnoor-singh"),
    (2026, "pyala-avinash"), (2026, "yash-thakur"), (2026, "vyshak-vijaykumar"),
    (2026, "harpreet-brar"), (2026, "vaibhav-suryavanshi"), (2026, "shubham-dubey"),
    (2026, "yudhvir-singh"), (2026, "sandeep-sharma"), (2026, "tushar-deshpande"),
    (2026, "suyash-sharma"), (2026, "yash-dayal"), (2026, "rasikh-dar"),
    (2026, "swapnil-singh"), (2026, "abhinandan-singh"), (2026, "aniket-verma"),
    (2026, "smaran-ravichandran"), (2026, "harsh-dubey"), (2026, "zeeshan-ansari"),
}


def valid_franchises_for_year(year: int) -> Set[str]:
    teams = {"DC_DEL", "KXIP", "KKR", "MI", "RCB"}
    if year not in (2016, 2017):
        teams.update({"CSK", "RR"})
    if year <= 2012:
        teams.add("DC_HYD")
    else:
        teams.add("SRH")
    if year == 2011:
        teams.add("KTK")
    if 2011 <= year <= 2013:
        teams.add("PWI")
    if year in (2016, 2017):
        teams.update({"RPS", "GL"})
    if year >= 2022:
        teams.update({"GT", "LSG"})
    return teams


def normalize_franchise(raw: str, context_year: Optional[int] = None) -> Optional[str]:
    if not raw:
        return None
    s = raw.strip().lower()
    if not s or s in ("none", "n/a", "na", "-", "—", "–", "unsold", "new"):
        return None
    if "chennai" in s or s == "csk":
        return "CSK"
    if "mumbai" in s or s == "mi":
        return "MI"
    if "kolkata" in s or s == "kkr":
        return "KKR"
    if "rajasthan" in s or s == "rr":
        return "RR"
    if "royal challengers" in s or "bangalore" in s or "bengaluru" in s or s == "rcb":
        return "RCB"
    if "delhi" in s or s in ("dd", "dc"):
        if s == "dc" and context_year is not None and context_year <= 2012:
            return "DC_HYD"
        return "DC_DEL"
    if "deccan" in s or s == "dec" or s == "dch":
        return "DC_HYD"
    if "sunrisers" in s or "hyderabad" in s or s == "srh":
        if "deccan" in s:
            return "DC_HYD"
        return "SRH"
    if "kings xi" in s or "punjab" in s or s in ("kxip", "pbks"):
        return "KXIP"
    if "kochi" in s or s == "ktk":
        return "KTK"
    if "pune warriors" in s or s == "pwi":
        return "PWI"
    if "rising pune" in s or s in ("rps", "rpsg"):
        return "RPS"
    if "gujarat lions" in s or s == "gl":
        return "GL"
    if "gujarat titans" in s or s == "gt":
        return "GT"
    if "lucknow" in s or s == "lsg":
        return "LSG"
    return None


def strip_wiki_markup(text: str) -> str:
    if not text:
        return ""
    s = text
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"<ref[^/]*/>", "", s)
    s = re.sub(r"<br\s*/?>", " ", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)

    def repl_sortname(m):
        parts = []
        for p in m.group(1).split("|"):
            p = p.strip()
            if "=" in p:
                k, v = p.split("=", 1)
                if k.strip().isdigit():
                    parts.append(v.strip())
            else:
                parts.append(p)
        return " ".join(parts[:2]).strip()

    s = re.sub(r"\{\{[Ss]ortname\|([^}]+)\}\}", repl_sortname, s)
    s = re.sub(r"\{\{[Tt]ooltip\|([^|}]+)\|[^}]+\}\}", r"\1", s)
    s = re.sub(r"\{\{[Aa]bbr\|([^|}]+)\|[^}]+\}\}", r"\1", s)

    # Convert {{INRConvert|18|c|lk=on}} / {{INRConvert|1=14|2=c}} / {{INRConvert|125|m}} / {{INRConvert|30|l}}
    def repl_inr_convert(m):
        pos_parts = []
        for p in m.group(1).split("|"):
            p = p.strip()
            if "=" in p:
                k, v = p.split("=", 1)
                if k.strip().isdigit():
                    pos_parts.append(v.strip())
            else:
                pos_parts.append(p)
        num = pos_parts[0] if len(pos_parts) >= 1 else ""
        unit = pos_parts[1].lower() if len(pos_parts) >= 2 else ""
        if unit in ("c", "cr", "crore"):
            return f"{num} crore"
        if unit in ("l", "lac", "lakh"):
            return f"{num} lakh"
        if unit in ("m", "million"):
            return f"{num} million_inr"
        return f"{num} {unit}"

    s = re.sub(r"\{\{INRConvert\|([^}]+)\}\}", repl_inr_convert, s, flags=re.I)
    s = re.sub(r"\{\{INR\|[^}]*\}\}", "₹", s)
    s = re.sub(r"\{\{USD\|?([^}]*)\}\}", lambda m: "$" + m.group(1), s)
    s = re.sub(r"\{\{[Nn]/?[Aa]\}\}", "N/A", s)
    s = re.sub(r"\{\{nbsp\}\}", " ", s)

    def repl_flag(m):
        code = m.group(1).split("|")[0].strip().lower()
        return COUNTRY_ALIASES.get(code, code.upper())

    s = re.sub(r"\{\{(?:cr|cricon|cr-rt|flagicon|flagu|flag|bk|bkicon)\|([^}]+)\}\}", repl_flag, s, flags=re.I)

    def repl_bare_country(m):
        code = m.group(1).strip().lower()
        return COUNTRY_ALIASES.get(code, "")

    s = re.sub(r"\{\{([A-Za-z]{2,4})\}\}", repl_bare_country, s)
    s = re.sub(r"\{\{[Ss]ort\|[^|}]+\|([^}]+)\}\}", r"\1", s)

    for _ in range(3):
        s = re.sub(r"\{\{[^{}]*\}\}", " ", s)

    s = re.sub(r"\[\[[^|\]]+\|([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"\[\[([^\]]+)\]\]", r"\1", s)
    s = s.replace("'''", "").replace("''", "")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def canonical_player_name(raw: str) -> str:
    s = strip_wiki_markup(raw)
    s = re.sub(r"\s*\([^)]*\)\s*", " ", s)
    s = re.sub(r"[†*#]+", "", s).strip()
    s = re.sub(r"\s+", " ", s).strip()
    low = s.lower()
    if low in PLAYER_NAME_ALIASES:
        return PLAYER_NAME_ALIASES[low]
    return s


def slugify_player_id(name: str) -> str:
    s = name.lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "unknown-player"


def normalize_country(raw: str) -> Tuple[str, bool]:
    s = strip_wiki_markup(raw).lower()
    for token in re.split(r"[,/|]+", s):
        t = token.strip()
        if t in COUNTRY_ALIASES:
            c = COUNTRY_ALIASES[t]
            return c, (c != "India")
        for k, v in COUNTRY_ALIASES.items():
            if len(k) > 3 and k in t:
                return v, (v != "India")
    if s in ("india", "ind"):
        return "India", False
    if s and s not in ("n/a", "-", "unknown"):
        titled = s.title()
        return titled, (titled != "India")
    return "India", False


def normalize_role(raw: str, set_name: str = "") -> str:
    combined = f"{raw} {set_name}".lower()
    if "wicket" in combined or "keeper" in combined or re.search(r"\bu?wk\d*\b", combined):
        return "Wicketkeeper"
    if (
        "all-round" in combined
        or "all round" in combined
        or "allround" in combined
        or re.search(r"\bu?al\d*\b", combined)
    ):
        return "All-Rounder"
    if (
        "bowl" in combined
        or "pacer" in combined
        or "spin" in combined
        or "fast" in combined
        or re.search(r"\bu?(?:fa|sp)\d*\b", combined)
    ):
        return "Bowler"
    if "bat" in combined or re.search(r"\bu?ba\d*\b", combined):
        return "Batter"
    return "Batter"


def parse_price_lakhs(raw: str, year: int) -> Tuple[Optional[int], str]:
    s = strip_wiki_markup(raw).lower().replace(",", "").strip()
    if not s or s in ("n/a", "na", "-", "—", "–", "unsold", "retained", "traded", "draft"):
        return None, "verified"

    m = re.search(r"(\d+(?:\.\d+)?)", s)
    if not m:
        return None, "verified"
    num = float(m.group(1))

    if "million_inr" in s:
        lakhs = int(round((num * 10.0) / 5.0) * 5)
        return lakhs, "verified"

    if "$" in raw or "usd" in s or (year <= 2013 and num >= 5000):
        usd = num
        if "million" in s or re.search(r"\bm\b", s):
            usd = num * 1_000_000
        elif "k" in s:
            usd = num * 1_000
        elif year <= 2013 and num < 2000 and "lakh" not in s and "crore" not in s and "cr" not in s:
            if num >= 10:
                usd = num * 1_000
        rate = USD_TO_INR_RATE.get(year, 50.0)
        lakhs = int(round((usd * rate) / 100_000.0 / 5.0) * 5)
        return max(10, lakhs), "recovered"

    if "crore" in s or re.search(r"\bcr?\b", s):
        lakhs = int(round((num * 100.0) / 5.0) * 5)
        return lakhs, "verified"

    if "lakh" in s or "lac" in s or re.search(r"\bl\b", s):
        lakhs = int(round(num / 5.0) * 5)
        return lakhs, "verified"

    if num <= 25 and "." in m.group(1):
        lakhs = int(round((num * 100.0) / 5.0) * 5)
        return lakhs, "verified"

    lakhs = int(round(num / 5.0) * 5)
    return max(0, lakhs), "verified"


def extract_wikitables(wt: str) -> List[str]:
    """Extract top-level {| ... |} blocks cleanly using line-start stack depth."""
    tables: List[str] = []
    depth = 0
    start = -1
    pos = 0
    for line in wt.splitlines(keepends=True):
        s = line.lstrip()
        if s.startswith("{|"):
            if depth == 0:
                start = pos
            depth += 1
        elif s.startswith("|}") and depth > 0:
            depth -= 1
            if depth == 0 and start >= 0:
                tables.append(wt[start : pos + len(line)])
                start = -1
        pos += len(line)
    return tables


def parse_wikitable_with_banners(
    table_text: str,
) -> Tuple[Optional[str], List[str], List[Tuple[Optional[str], List[str]]]]:
    """
    Parse wikitable into (caption, headers, [(section_banner, row_cells), ...]).
    Tracks full-width inline team banners like !colspan="5"|'''[[Chennai Super Kings]]'''
    so multi-team Retained/Released tables attach the right team to every row!
    """
    caption = None
    cap_m = re.search(r"^\|\+\s*(.+)$", table_text, re.M)
    if cap_m:
        caption = strip_wiki_markup(cap_m.group(1))

    raw_rows = re.split(r"\n\|-[^\n]*", table_text)
    grid: List[Tuple[Optional[str], List[str]]] = []
    header_rows: List[List[str]] = []
    current_banner: Optional[str] = None

    def split_cells(line: str, sep: str) -> List[str]:
        parts = []
        buf = []
        depth_sq = 0
        depth_cu = 0
        i = 0
        while i < len(line):
            ch2 = line[i : i + 2]
            if ch2 == "[[":
                depth_sq += 1
                buf.append(ch2)
                i += 2
                continue
            if ch2 == "]]":
                depth_sq = max(0, depth_sq - 1)
                buf.append(ch2)
                i += 2
                continue
            if ch2 == "{{":
                depth_cu += 1
                buf.append(ch2)
                i += 2
                continue
            if ch2 == "}}":
                depth_cu = max(0, depth_cu - 1)
                buf.append(ch2)
                i += 2
                continue
            if depth_sq == 0 and depth_cu == 0 and ch2 == sep:
                parts.append("".join(buf))
                buf = []
                i += 2
                continue
            buf.append(line[i])
            i += 1
        parts.append("".join(buf))
        return parts

    active_rowspans: Dict[int, Tuple[int, str]] = {}

    for raw_row in raw_rows:
        lines = [l.rstrip() for l in raw_row.splitlines() if l.strip()]
        cell_specs: List[Tuple[bool, int, int, str]] = []

        for l in lines:
            if l.startswith("{|") or l.startswith("|+") or l.startswith("|}"):
                continue
            if l.startswith("!"):
                is_hdr = True
                chunks = split_cells(l[1:], "!!")
            elif l.startswith("|"):
                is_hdr = False
                chunks = split_cells(l[1:], "||")
            else:
                continue

            for ch in chunks:
                attr = ""
                content = ch
                depth_sq = 0
                depth_cu = 0
                for i, c in enumerate(ch):
                    if ch[i : i + 2] == "[[":
                        depth_sq += 1
                    elif ch[i : i + 2] == "]]":
                        depth_sq = max(0, depth_sq - 1)
                    elif ch[i : i + 2] == "{{":
                        depth_cu += 1
                    elif ch[i : i + 2] == "}}":
                        depth_cu = max(0, depth_cu - 1)
                    elif c == "|" and depth_sq == 0 and depth_cu == 0:
                        attr = ch[:i]
                        content = ch[i + 1 :]
                        break
                rs = 1
                cs = 1
                m_rs = re.search(r"rowspan\s*=\s*\"?(\d+)", attr, re.I)
                if m_rs:
                    rs = int(m_rs.group(1))
                m_cs = re.search(r"colspan\s*=\s*\"?(\d+)", attr, re.I)
                if m_cs:
                    cs = int(m_cs.group(1))
                cell_specs.append((is_hdr, rs, cs, strip_wiki_markup(content)))

        if not cell_specs:
            continue

        # Detect full-width section banner (e.g., team banner or Set banner)
        if len(cell_specs) == 1 and cell_specs[0][2] >= 3:
            current_banner = cell_specs[0][3]
            active_rowspans.clear()
            continue

        row_cells: List[str] = []
        col = 0

        def fill_active():
            nonlocal col
            while col in active_rowspans:
                rem, val = active_rowspans[col]
                row_cells.append(val)
                if rem > 1:
                    active_rowspans[col] = (rem - 1, val)
                else:
                    del active_rowspans[col]
                col += 1

        fill_active()
        all_hdr = all(sp[0] for sp in cell_specs)
        for is_hdr, rs, cs, val in cell_specs:
            fill_active()
            for offset in range(cs):
                row_cells.append(val)
                if rs > 1:
                    active_rowspans[col + offset] = (rs - 1, val)
            col += cs
        fill_active()

        if all_hdr and not grid:
            header_rows.append(row_cells)
        else:
            grid.append((current_banner, row_cells))

    headers = header_rows[-1] if header_rows else []
    return caption, headers, grid


def load_cricsheet_rosters() -> Dict[int, Dict[str, Set[str]]]:
    """Read official Cricsheet match rosters by season_year -> franchise_id -> set(short_names)."""
    rosters: Dict[int, Dict[str, Set[str]]] = defaultdict(lambda: defaultdict(set))
    if not os.path.exists(CRICSHEET_ZIP):
        return rosters

    with zipfile.ZipFile(CRICSHEET_ZIP, "r") as zf:
        for name in zf.namelist():
            if not name.endswith(".json"):
                continue
            try:
                data = json.loads(zf.read(name))
                info = data.get("info", {})
                season_raw = str(info.get("season", ""))
                if "2007/08" in season_raw:
                    year = 2008
                elif "2009/10" in season_raw:
                    year = 2010
                elif "2020/21" in season_raw:
                    year = 2020
                else:
                    m = re.search(r"(20\d\d)", season_raw)
                    if not m:
                        continue
                    year = int(m.group(1))
                for team_name, plist in info.get("players", {}).items():
                    fid = normalize_franchise(team_name, year)
                    if not fid:
                        continue
                    for pname in plist:
                        rosters[year][fid].add(pname.strip())
            except Exception:
                continue
    return rosters


def build_dataset() -> Dict[str, Any]:
    players_registry: Dict[str, Dict[str, Any]] = {}
    auction_pools: List[Dict[str, Any]] = []
    # season_rosters[year][franchise_id][player_id] = {salary, status, is_capped, source}
    season_rosters: Dict[int, Dict[str, Dict[str, Dict[str, Any]]]] = defaultdict(
        lambda: defaultdict(dict)
    )
    # Track trades happening BEFORE auction `year` (from_fid, to_fid, salary)
    pre_auction_trades: Dict[int, List[Tuple[str, str, Optional[str], int, str]]] = defaultdict(list)
    known_last_salary: Dict[str, int] = {}
    first_capped_year: Dict[str, int] = {}
    known_bowler_style: Dict[str, str] = {}  # player_id -> 'Fast' | 'Spin'
    seasons_meta: List[Dict[str, Any]] = []

    def register_player(
        name: str,
        nationality: Optional[str] = None,
        is_overseas: Optional[bool] = None,
        role: Optional[str] = None,
    ) -> str:
        cname = canonical_player_name(name)
        pid = slugify_player_id(cname)
        if not cname or len(cname) < 2 or pid == "unknown-player":
            return ""
        if pid in KNOWN_SINGLE_ERA_COUNTRIES:
            known_nat, known_role = KNOWN_SINGLE_ERA_COUNTRIES[pid]
            if not nationality or nationality in ("India", "Overseas", "Barbados"):
                nationality = known_nat
                is_overseas = known_nat != "India"
            if not role or role == "Batter":
                role = known_role
        if pid in KNOWN_ROLE_OVERRIDES:
            role = KNOWN_ROLE_OVERRIDES[pid]
        if pid not in players_registry:
            nat = nationality or "India"
            ovs = is_overseas if is_overseas is not None else (nat != "India")
            players_registry[pid] = {
                "id": pid,
                "fullName": cname,
                "nationality": nat,
                "isOverseas": ovs,
                "primaryRole": role or "Batter",
            }
        else:
            existing = players_registry[pid]
            if nationality and existing["nationality"] in ("India", "Overseas", "Barbados") and nationality not in ("India", "Overseas", "Barbados"):
                existing["nationality"] = nationality
                existing["isOverseas"] = True
            if pid in KNOWN_ROLE_OVERRIDES:
                existing["primaryRole"] = KNOWN_ROLE_OVERRIDES[pid]
            elif role and existing["primaryRole"] == "Batter" and role != "Batter":
                existing["primaryRole"] = role
        return pid

    def infer_capped(year: int, pid: str, explicit_capped: Optional[bool] = None) -> bool:
        if (year, pid) in UNCAPPED_RETENTIONS_2025_2026:
            return False
        if explicit_capped is not None:
            if explicit_capped and pid not in first_capped_year:
                first_capped_year[pid] = year
            return explicit_capped
        if pid in first_capped_year and year >= first_capped_year[pid]:
            return True
        if pid in EARLY_INDIAN_CAPPED and year >= 2008:
            # Young stars like Kohli/Jadeja debuted internationally by 2009; Bumrah 2016; Pant/Iyer 2017-18
            if pid == "virat-kohli" and year == 2008:
                return False
            if pid == "ravindra-jadeja" and year == 2008:
                return False
            if pid in ("jasprit-bumrah", "hardik-pandya") and year < 2016:
                return False
            if pid in ("rishabh-pant", "shreyas-iyer") and year < 2017:
                return False
            if pid in ("kuldeep-yadav", "yuzvendra-chahal") and year < 2016:
                return False
            if pid == "kl-rahul" and year < 2015:
                return False
            return True
        pinfo = players_registry.get(pid)
        if pinfo and pinfo["isOverseas"]:
            return True
        return False

    cricsheet_rosters = load_cricsheet_rosters()

    csv2022_rows: List[Dict[str, str]] = []
    csv2022_path = os.path.join(CACHE_DIR, "ipl_2022_dataset.csv")
    if os.path.exists(csv2022_path):
        with open(csv2022_path, "r", encoding="utf-8", errors="ignore") as f:
            csv2022_rows = list(csv.DictReader(f))

    csv2024_rows: List[Dict[str, str]] = []
    csv2024_path = os.path.join(CACHE_DIR, "ipl_2024_dataset.csv")
    if os.path.exists(csv2024_path):
        with open(csv2024_path, "r", encoding="utf-8", errors="ignore") as f:
            csv2024_rows = list(csv.DictReader(f))

    # First pass: parse all 2008..2026 Wikipedia auction + retention + release + trade tables
    for year in range(2008, 2027):
        if year == 2008:
            fname = "List_of_2008_Indian_Premier_League_auctions_and_personnel_signings.txt"
            src_title = "Wikipedia: List of 2008 Indian Premier League auctions and personnel signings"
        else:
            fname = f"List_of_{year}_Indian_Premier_League_personnel_changes.txt"
            src_title = f"Wikipedia: List of {year} Indian Premier League personnel changes"

        wt_path = os.path.join(CACHE_DIR, fname)
        with open(wt_path, "r", encoding="utf-8") as f:
            wt = f.read()

        tables = extract_wikitables(wt)
        year_valid_teams = valid_franchises_for_year(year)
        year_pool_entries: Dict[str, Dict[str, Any]] = {}
        order_counter = 0

        def add_pool_entry(
            name: str,
            nat_raw: str,
            role_raw: str,
            base_lakhs: Optional[int],
            explicit_capped: Optional[bool],
            is_marquee: bool,
            set_name: Optional[str],
            prev_fid: Optional[str],
            outcome: str,
            sold_lakhs: Optional[int],
            source_ref: str,
            ver_status: str,
            sold_fid: Optional[str] = None,
        ):
            nonlocal order_counter
            cname = canonical_player_name(name)
            if not cname or len(cname) < 2 or cname.lower() in ("name", "player", "total", "n/a"):
                return
            nat, is_os = normalize_country(nat_raw) if nat_raw else ("India", False)
            role = normalize_role(role_raw, set_name or "")
            pid = register_player(cname, nat if nat_raw else None, is_os if nat_raw else None, role)
            if not pid:
                return

            is_capped = infer_capped(year, pid, explicit_capped)
            bp = base_lakhs
            vstat = ver_status
            if bp is None or bp <= 0:
                if sold_lakhs and sold_lakhs >= 200:
                    bp = 100
                elif is_capped:
                    bp = 50
                else:
                    bp = 20
                vstat = "recovered"
            if sold_lakhs and bp > sold_lakhs:
                bp = min(20, sold_lakhs)

            if pid in year_pool_entries:
                return

            order_counter += 1
            year_pool_entries[pid] = {
                "id": f"{year}-{pid}",
                "seasonYear": year,
                "playerId": pid,
                "basePriceLakhs": bp,
                "isCapped": is_capped,
                "isMarquee": is_marquee,
                "auctionSet": set_name,
                "auctionOrder": order_counter,
                "previousFranchiseId": prev_fid,
                "historicalOutcome": outcome,
                "historicalSoldPriceLakhs": sold_lakhs,
                "dataSource": source_ref,
                "verificationStatus": vstat,
            }

            if outcome == "sold" and sold_fid and sold_fid in year_valid_teams:
                sal = sold_lakhs or bp
                known_last_salary[pid] = sal
                season_rosters[year][sold_fid][pid] = {
                    "salary": sal,
                    "status": "verified" if vstat == "verified" else "reported",
                    "is_capped": is_capped,
                    "source": source_ref,
                }

        for t in tables:
            caption, headers, banner_rows = parse_wikitable_with_banners(t)
            if not banner_rows:
                continue
            hdr_lower = [h.lower() for h in headers]
            hdr_joined = " | ".join(hdr_lower)
            cap_lower = (caption or "").lower()

            # A) Traded players table (From -> To)
            if ("from" in hdr_lower and "to" in hdr_lower) and ("player" in hdr_joined or "name" in hdr_joined):
                p_idx = next((i for i, h in enumerate(hdr_lower) if "player" in h or "name" in h), -1)
                n_idx = next((i for i, h in enumerate(hdr_lower) if "nat" in h), -1)
                s_idx = next((i for i, h in enumerate(hdr_lower) if "salary" in h and "before" not in h), -1)
                if s_idx == -1:
                    s_idx = next((i for i, h in enumerate(hdr_lower) if "salary" in h), -1)
                f_idx = hdr_lower.index("from")
                t_idx = hdr_lower.index("to")
                for _, r in banner_rows:
                    if p_idx < len(r) and f_idx < len(r) and t_idx < len(r):
                        nat_raw = r[n_idx] if 0 <= n_idx < len(r) else ""
                        nat, is_os = normalize_country(nat_raw) if nat_raw else ("India", False)
                        pid = register_player(r[p_idx], nat if nat_raw else None, is_os if nat_raw else None, None)
                        if not pid:
                            continue
                        from_fid = normalize_franchise(r[f_idx], year - 1)
                        to_fid = normalize_franchise(r[t_idx], year)
                        sal, _ = parse_price_lakhs(r[s_idx], year) if 0 <= s_idx < len(r) else (None, "verified")
                        final_sal = sal if sal and sal > 0 else known_last_salary.get(pid, 100)
                        if final_sal > 0:
                            known_last_salary[pid] = final_sal
                        if to_fid and to_fid in year_valid_teams:
                            pre_auction_trades[year].append((pid, to_fid, from_fid, final_sal, src_title))
                            is_cap = infer_capped(year, pid, True if final_sal >= 200 else None)
                            season_rosters[year][to_fid][pid] = {
                                "salary": final_sal,
                                "status": "verified" if sal and sal > 0 else "reported",
                                "is_capped": is_cap,
                                "source": src_title,
                            }
                continue

            # B) Retained / Released / Draft Tables (with either caption OR inline team banners!)
            is_replacement_table = "replacement" in hdr_joined or "withdrawn" in cap_lower
            is_auction_table = (
                not is_replacement_table
                and (
                    "base price" in hdr_joined
                    or "reserve price" in hdr_joined
                    or "winning bid" in hdr_joined
                    or "auctioned price" in hdr_joined
                    or "sold price" in hdr_joined
                )
            )
            if not is_auction_table and (
                "salary" in hdr_joined
                or "retained" in hdr_joined
                or "contract" in hdr_joined
                or "price" in hdr_joined
            ):
                cap_team = normalize_franchise(caption or "", year)
                p_idx = next((i for i, h in enumerate(hdr_lower) if "player" in h or "name" in h), 0)
                n_idx = next((i for i, h in enumerate(hdr_lower) if "nat" in h or "country" in h), -1)
                t_idx = next((i for i, h in enumerate(hdr_lower) if h == "team" or "franchise" in h), -1)
                # Prefer actual salary / contract column over mega deduction column if both exist
                s_idx = next(
                    (
                        i
                        for i, h in enumerate(hdr_lower)
                        if ("salary" in h or "price" in h or "contract" in h) and "deduction" not in h
                    ),
                    -1,
                )
                if s_idx == -1:
                    s_idx = next((i for i, h in enumerate(hdr_lower) if "salary" in h or "price" in h), -1)

                for banner, r in banner_rows:
                    if len(r) < 2 or p_idx >= len(r):
                        continue
                    pname = r[p_idx]
                    if not pname or pname.lower() in ("total", "purse", "remaining", "player", "name"):
                        continue

                    row_team = (
                        normalize_franchise(r[t_idx], year)
                        if 0 <= t_idx < len(r)
                        else (normalize_franchise(banner or "", year) or cap_team)
                    )
                    if not row_team or row_team not in year_valid_teams:
                        continue

                    nat_raw = r[n_idx] if 0 <= n_idx < len(r) else ""
                    nat, is_os = normalize_country(nat_raw) if nat_raw else ("India", False)
                    pid = register_player(pname, nat if nat_raw else None, is_os if nat_raw else None, None)
                    if not pid:
                        continue

                    sal, vstat = (
                        parse_price_lakhs(r[s_idx], year) if 0 <= s_idx < len(r) else (None, "estimated")
                    )
                    final_sal = sal if sal and sal > 0 else known_last_salary.get(pid, 100)
                    if final_sal > 0:
                        known_last_salary[pid] = final_sal

                    is_cap = infer_capped(year, pid, None if (year, pid) in UNCAPPED_RETENTIONS_2025_2026 else (True if final_sal >= 200 else None))
                    rec = {
                        "salary": final_sal,
                        "status": "verified" if sal and sal > 0 else "estimated",
                        "is_capped": is_cap,
                        "source": src_title,
                    }

                    # Determine if this table is Retained (for `year`) vs Released (from `year-1`)
                    # Note: both Retained and Released players belonged to `row_team` in `year - 1`
                    # unless traded in `year`. In `2016` Draft (`RPS`/`GL`), players joined RPS/GL in `2016`.
                    is_draft_2016 = year == 2016 and row_team in ("RPS", "GL")
                    is_released_only = "released" in cap_lower or (
                        "date" not in hdr_joined and "deduction" not in hdr_joined and len(banner_rows) > 85
                    )
                    if not is_released_only:
                        season_rosters[year][row_team][pid] = rec

                    if year > 2008 and not is_draft_2016:
                        prev_teams = valid_franchises_for_year(year - 1)
                        prev_fid = row_team
                        if prev_fid in prev_teams or (year == 2013 and row_team == "SRH"):
                            # Store in year-1 roster (prefer verified salary if missing/estimated)
                            existing_prev = season_rosters[year - 1][prev_fid].get(pid)
                            if not existing_prev or (
                                existing_prev["status"] != "verified" and rec["status"] == "verified"
                            ):
                                season_rosters[year - 1][prev_fid][pid] = rec
                continue

            # C) 2008 Icon / Under-19 / Pre-Auction Signings (no salary column on some signings)
            if not is_auction_table:
                if year == 2008 and ("team" in hdr_joined and ("name" in hdr_joined or "player" in hdr_joined)):
                    p_idx = next((i for i, h in enumerate(hdr_lower) if "name" in h or "player" in h), 0)
                    t_idx = next((i for i, h in enumerate(hdr_lower) if "team" in h), -1)
                    n_idx = next((i for i, h in enumerate(hdr_lower) if "nat" in h), -1)
                    s_idx = next((i for i, h in enumerate(hdr_lower) if "salary" in h), -1)
                    for _, r in banner_rows:
                        if p_idx < len(r) and t_idx < len(r):
                            fid = normalize_franchise(r[t_idx], 2008)
                            if not fid:
                                continue
                            nat_raw = r[n_idx] if 0 <= n_idx < len(r) else ""
                            nat, is_os = normalize_country(nat_raw) if nat_raw else ("India", False)
                            pid = register_player(r[p_idx], nat if nat_raw else None, is_os if nat_raw else None, None)
                            if not pid:
                                continue
                            sal, vstat = (
                                parse_price_lakhs(r[s_idx], 2008) if 0 <= s_idx < len(r) else (None, "estimated")
                            )
                            is_cap = infer_capped(2008, pid, None)
                            final_sal = sal if sal and sal > 0 else (200 if is_cap else 20)
                            season_rosters[2008][fid][pid] = {
                                "salary": final_sal,
                                "status": vstat if sal and sal > 0 else "estimated",
                                "is_capped": is_cap,
                                "source": src_title,
                            }
                continue

            # D) Auction Table (2008..2026)
            col_name = next((i for i, h in enumerate(hdr_lower) if h in ("name", "player") or "name" in h or "player" in h), -1)
            col_nat = next((i for i, h in enumerate(hdr_lower) if "country" in h or "nat" in h), -1)
            col_role = next((i for i, h in enumerate(hdr_lower) if "role" in h or "speciality" in h), -1)
            col_cap = next((i for i, h in enumerate(hdr_lower) if "capped" in h or "category" in h), -1)
            col_set = next((i for i, h in enumerate(hdr_lower) if h == "set"), -1)
            if col_set == -1:
                col_set = next((i for i, h in enumerate(hdr_lower) if "set no" in h), -1)
            col_base = next((i for i, h in enumerate(hdr_lower) if "base price" in h or "reserve price" in h), -1)
            col_sold = next((i for i, h in enumerate(hdr_lower) if "auctioned price" in h or "winning bid" in h or "sold price" in h), -1)

            col_team = -1
            col_prev_team = -1
            for i, h in enumerate(hdr_lower):
                if "team" in h or "franchise" in h:
                    if str(year) in h or h in ("team", "franchise"):
                        if col_team == -1:
                            col_team = i
                    elif str(year - 1) in h or "previous" in h:
                        if col_prev_team == -1:
                            col_prev_team = i
            if col_team == -1:
                col_team = next((i for i, h in enumerate(hdr_lower) if "team" in h or "franchise" in h), -1)
            if col_name == -1:
                continue

            set_label = caption if ("set" in cap_lower or "accelerated" in cap_lower) else None
            is_marquee_table = "marquee" in cap_lower or "m1" in cap_lower or "m2" in cap_lower

            for banner, r in banner_rows:
                if col_name >= len(r):
                    continue
                pname = r[col_name]
                if not pname or pname.lower() in ("name", "player", "n/a"):
                    continue

                nat_raw = r[col_nat] if 0 <= col_nat < len(r) else ""
                role_raw = r[col_role] if 0 <= col_role < len(r) else ""
                cap_raw = r[col_cap] if 0 <= col_cap < len(r) else ""
                row_set = r[col_set] if 0 <= col_set < len(r) else (banner or set_label or "")
                base_raw = r[col_base] if 0 <= col_base < len(r) else ""
                sold_raw = r[col_sold] if 0 <= col_sold < len(r) else ""
                team_raw = r[col_team] if 0 <= col_team < len(r) else ""
                prev_raw = r[col_prev_team] if 0 <= col_prev_team < len(r) else ""

                explicit_capped: Optional[bool] = None
                if cap_raw or set_label or banner:
                    joined_cap = f"{cap_raw} {set_label or ''} {banner or ''} {row_set}".lower()
                    if "uncapped" in joined_cap or row_set.lower().startswith("u"):
                        explicit_capped = False
                    elif "capped" in joined_cap or "marquee" in joined_cap:
                        explicit_capped = True

                row_set_code = row_set.strip().upper()
                is_marquee = (
                    is_marquee_table
                    or row_set_code in ("M", "M1", "M2", "MARQUEE")
                    or "marquee" in (set_label or "").lower()
                    or (year == 2008 and row_set_code in ("A", "B"))
                    or (year == 2014 and row_set_code in ("1", "2"))
                )

                # Detect Fast vs Spin bowler style from role/set
                combined_style = f"{role_raw} {row_set} {set_label or ''}".lower()
                if "fast" in combined_style or "pace" in combined_style or re.search(r"\b(u?fa\d*)\b", combined_style):
                    b_pid = slugify_player_id(canonical_player_name(pname))
                    if b_pid:
                        known_bowler_style[b_pid] = "Fast"
                elif "spin" in combined_style or re.search(r"\b(u?sp\d*)\b", combined_style):
                    b_pid = slugify_player_id(canonical_player_name(pname))
                    if b_pid:
                        known_bowler_style[b_pid] = "Spin"

                base_lakhs, vstat_b = parse_price_lakhs(base_raw, year)
                sold_lakhs, vstat_s = parse_price_lakhs(sold_raw, year)
                sold_fid = normalize_franchise(team_raw, year)
                prev_fid = normalize_franchise(prev_raw, year - 1)
                if year == 2013 and prev_fid == "DC_HYD":
                    prev_fid = "SRH"

                if "unsold" in team_raw.lower() or "unsold" in sold_raw.lower() or not sold_fid:
                    outcome = "unsold"
                    sold_lakhs = None
                    sold_fid = None
                else:
                    outcome = "sold"

                vstat = "recovered" if (vstat_b == "recovered" or vstat_s == "recovered") else "verified"
                add_pool_entry(
                    name=pname,
                    nat_raw=nat_raw,
                    role_raw=role_raw,
                    base_lakhs=base_lakhs,
                    explicit_capped=explicit_capped,
                    is_marquee=is_marquee,
                    set_name=row_set or set_label,
                    prev_fid=prev_fid,
                    outcome=outcome,
                    sold_lakhs=sold_lakhs,
                    source_ref=src_title,
                    ver_status=vstat,
                    sold_fid=sold_fid,
                )

        # Enrich 2022 with complete sold + unsold CSV
        if year == 2022 and csv2022_rows:
            for row in csv2022_rows:
                pname = row.get("Player", "").strip()
                if not pname:
                    continue
                bp_raw = row.get("Base Price", "").strip()
                if bp_raw.lower() == "draft pick":
                    continue
                bp_lakhs, _ = parse_price_lakhs(bp_raw, 2022)
                role_raw = row.get("TYPE", "")
                cost_cr = row.get("COST IN ₹ (CR.)", "").strip()
                sold_lakhs = int(round(float(cost_cr) * 100 / 5) * 5) if cost_cr and float(cost_cr) > 0 else None
                team_raw = row.get("Team", "").strip()
                prev_raw = row.get("2021 Squad", "").strip()
                sold_fid = normalize_franchise(team_raw, 2022)
                prev_fid = normalize_franchise(prev_raw, 2021)
                outcome = "sold" if sold_fid and sold_lakhs else "unsold"

                add_pool_entry(
                    name=pname,
                    nat_raw="",
                    role_raw=role_raw,
                    base_lakhs=bp_lakhs,
                    explicit_capped=True if (bp_lakhs and bp_lakhs >= 40) else False,
                    is_marquee=bool(bp_lakhs and bp_lakhs >= 200 and outcome == "sold"),
                    set_name="2022 Official Pool",
                    prev_fid=prev_fid,
                    outcome=outcome,
                    sold_lakhs=sold_lakhs,
                    source_ref="GitHub/IPL 2022 Mega Auction Dataset + Wikipedia",
                    ver_status="verified",
                    sold_fid=sold_fid,
                )

        # Enrich 2024 with complete sold + unsold CSV
        if year == 2024 and csv2024_rows:
            team_alias_2024 = {
                "PK": "KXIP",
                "SH": "SRH",
                "DC": "DC_DEL",
                "CSK": "CSK",
                "MI": "MI",
                "KKR": "KKR",
                "RR": "RR",
                "RCB": "RCB",
                "GT": "GT",
                "LSG": "LSG",
            }
            for row in csv2024_rows:
                pname = row.get("PLAYERS", "").strip()
                if not pname:
                    continue
                nat_raw = row.get("NATIONALITY", "").strip()
                is_os = nat_raw.lower() != "indian"
                role_raw = row.get("TYPE", "").strip()
                price_raw = row.get("PRICE", "").strip()
                team_raw = row.get("TEAM", "").strip()
                try:
                    price_lakhs = int(round(float(price_raw) / 100_000.0 / 5.0) * 5) if price_raw else None
                except ValueError:
                    price_lakhs = None

                if team_raw == "Un-Sold" or team_raw not in team_alias_2024:
                    outcome = "unsold"
                    bp_lakhs = price_lakhs or 20
                    sold_lakhs = None
                    sold_fid = None
                else:
                    outcome = "sold"
                    sold_fid = team_alias_2024[team_raw]
                    sold_lakhs = price_lakhs
                    bp_lakhs = 20 if (sold_lakhs and sold_lakhs <= 40) else (200 if (sold_lakhs and sold_lakhs >= 500) else 50)

                cname = canonical_player_name(pname)
                pid = slugify_player_id(cname)
                if pid in year_pool_entries:
                    continue
                add_pool_entry(
                    name=pname,
                    nat_raw="India" if not is_os else "Overseas",
                    role_raw=role_raw,
                    base_lakhs=bp_lakhs,
                    explicit_capped=True if (bp_lakhs >= 50 or is_os) else False,
                    is_marquee=False,
                    set_name="2024 Auction Pool",
                    prev_fid=None,
                    outcome=outcome,
                    sold_lakhs=sold_lakhs,
                    source_ref="GitHub/IPL 2024 Auction Dataset + Wikipedia",
                    ver_status="verified" if outcome == "unsold" else "recovered",
                    sold_fid=sold_fid,
                )

        entries_sorted = sorted(year_pool_entries.values(), key=lambda x: x["auctionOrder"])
        auction_pools.extend(entries_sorted)

        sold_cnt = sum(1 for e in entries_sorted if e["historicalOutcome"] == "sold")
        unsold_cnt = sum(1 for e in entries_sorted if e["historicalOutcome"] == "unsold")
        coverage = "complete" if unsold_cnt >= 10 or year == 2008 else ("partial_unsold" if unsold_cnt > 0 else "sold_only")
        notes = None
        if year == 2008:
            notes = "Inaugural IPL season: no 2007 previous-season squads exist; retention and RTM are disabled."
        elif coverage == "sold_only":
            notes = "Official historical summary records sold auction lots cleanly; complete unsold list for this year was not archived in the primary table."
        elif coverage == "partial_unsold":
            notes = "Includes all sold auction lots plus documented unsold entries from historical archives."

        seasons_meta.append({
            "seasonYear": year,
            "hasPreviousSeason": year > 2008,
            "poolCoverageStatus": coverage,
            "sourceSummary": src_title if year not in (2022, 2024) else f"{src_title} + Verified Auction Pool CSV",
            "notes": notes,
        })

    # Build strict Cricsheet short-name -> full-name resolver for 2008-2017 gap-filling
    full_names_by_init_sur: Dict[Tuple[str, str], List[str]] = defaultdict(list)
    for p in players_registry.values():
        parts = p["fullName"].split()
        if len(parts) >= 2 and not re.match(r"^[A-Z]{1,3}$", parts[0]):
            full_names_by_init_sur[(parts[-1].lower(), parts[0][0].lower())].append(p["fullName"])

    def resolve_cricsheet_player(short_name: str) -> Optional[str]:
        if short_name in CRICSHEET_TO_FULL_NAME:
            return register_player(CRICSHEET_TO_FULL_NAME[short_name])
        cname = canonical_player_name(short_name)
        direct_pid = slugify_player_id(cname)
        if direct_pid in players_registry and not re.match(r"^[A-Z]{1,3}\s", cname):
            return direct_pid
        parts = short_name.split()
        if len(parts) >= 2:
            cands = full_names_by_init_sur.get((parts[-1].lower(), parts[0][0].lower()), [])
            if len(cands) == 1:
                return register_player(cands[0])
        return None

    # Fill pre-2018 missing retained squad members from Cricsheet ONLY via verified full-name resolution
    # (For 2018-2025, Wikipedia Retained+Released+Auction+Trades already gives complete real salaries!)
    for year in range(2008, 2018):
        valid_teams = valid_franchises_for_year(year)
        for fid, short_names in cricsheet_rosters.get(year, {}).items():
            if fid not in valid_teams:
                continue
            for short_name in short_names:
                pid = resolve_cricsheet_player(short_name)
                if not pid:
                    continue
                if pid not in season_rosters[year][fid]:
                    is_cap = infer_capped(year, pid, None)
                    est_sal = known_last_salary.get(pid, 100 if is_cap else 20)
                    sal_stat = "reported" if pid in known_last_salary else "estimated"
                    season_rosters[year][fid][pid] = {
                        "salary": est_sal,
                        "status": sal_stat,
                        "is_capped": is_cap,
                        "source": "Cricsheet Official IPL Match Roster (Resolved)",
                    }

    # Build previous_season_squads for auction_year 2009..2026 from season_rosters[auction_year - 1]
    # Enforce STRICT uniqueness per (auctionYear, playerId) by applying trades & prioritizing verified/latest team!
    previous_season_squads: List[Dict[str, Any]] = []
    for auction_year in range(2009, 2027):
        src_year = auction_year - 1
        valid_curr_teams = valid_franchises_for_year(auction_year)

        # Build player -> (franchise_id, info) for this auction_year
        player_team_map: Dict[str, Tuple[str, Dict[str, Any]]] = {}

        for fid, pmap in season_rosters.get(src_year, {}).items():
            target_fid = fid
            if auction_year == 2013 and fid == "DC_HYD":
                target_fid = "SRH"
            if target_fid not in valid_curr_teams:
                continue
            for pid, info in pmap.items():
                is_cap = infer_capped(auction_year, pid, info["is_capped"])
                entry = {
                    **info,
                    "is_capped": is_cap,
                }
                existing = player_team_map.get(pid)
                # Prefer verified Wikipedia salary over estimated Cricsheet entry
                if not existing or (existing[1]["status"] != "verified" and entry["status"] == "verified"):
                    player_team_map[pid] = (target_fid, entry)

        # Apply pre-auction trades entering `auction_year` (remove from old team, assign to new team)
        for pid, to_fid, from_fid, sal, src in pre_auction_trades.get(auction_year, []):
            if to_fid in valid_curr_teams:
                is_cap = infer_capped(auction_year, pid, None)
                player_team_map[pid] = (
                    to_fid,
                    {
                        "salary": sal,
                        "status": "verified",
                        "is_capped": is_cap,
                        "source": src,
                    },
                )

        for pid, (target_fid, info) in sorted(player_team_map.items()):
            previous_season_squads.append({
                "id": f"{auction_year}-{target_fid}-{pid}",
                "auctionYear": auction_year,
                "sourceSeasonYear": src_year,
                "franchiseId": target_fid,
                "playerId": pid,
                "isCapped": bool(info["is_capped"]),
                "contractSalaryLakhs": int(info["salary"]),
                "salaryStatus": info["status"],
                "dataSource": info["source"],
            })

    # Normalize canonical official IPL auction set labels & previous_franchise_id
    for entry in auction_pools:
        y = entry["seasonYear"]
        valid_prev = valid_franchises_for_year(y - 1) if y > 2008 else set()
        if y == 2013 and entry["previousFranchiseId"] == "DC_HYD":
            entry["previousFranchiseId"] = "SRH"
        elif entry["previousFranchiseId"] and entry["previousFranchiseId"] not in valid_franchises_for_year(y):
            if entry["previousFranchiseId"] not in valid_prev:
                entry["previousFranchiseId"] = None

        raw_set = str(entry.get("auctionSet") or "").strip()
        raw_low = raw_set.lower()
        pid = entry["playerId"]
        role = players_registry[pid]["primaryRole"]
        is_cap = entry["isCapped"]
        b_style = KNOWN_BOWLER_STYLE_OVERRIDES.get(pid) or known_bowler_style.get(pid)
        if not b_style and role == "Bowler":
            if "spin" in raw_low or re.search(r"\b(u?sp\d*)\b", raw_low):
                b_style = "Spin"
            else:
                b_style = "Fast"

        # Detect explicit round number (2, 3, etc.) from official set codes like BA2, FA2, UAL2
        m_rnd = re.search(r"\b(?:u?(?:ba|al|wk|fa|sp))(\d+)\b", raw_low)
        rnd_num = int(m_rnd.group(1)) if m_rnd else 1
        is_accel = "accelerated" in raw_low or "official pool" in raw_low or "auction pool" in raw_low

        if entry["isMarquee"]:
            entry["auctionSet"] = "Marquee (M2)" if ("m2" in raw_low or raw_set == "2") else "Marquee (M1)"
        elif is_accel:
            spec_label = (
                "Batters" if role == "Batter"
                else "All-Rounders" if role == "All-Rounder"
                else "Wicketkeepers" if role == "Wicketkeeper"
                else ("Spin Bowlers" if b_style == "Spin" else "Fast Bowlers")
            )
            cap_label = "Capped" if is_cap else "Uncapped"
            entry["auctionSet"] = f"Accelerated — {cap_label} {spec_label}"
        else:
            prefix = "" if is_cap else "U"
            cap_label = "Capped" if is_cap else "Uncapped"
            if role == "Batter":
                code, label = f"{prefix}BA{rnd_num}", f"{cap_label} Batters"
            elif role == "All-Rounder":
                code, label = f"{prefix}AL{rnd_num}", f"{cap_label} All-Rounders"
            elif role == "Wicketkeeper":
                code, label = f"{prefix}WK{rnd_num}", f"{cap_label} Wicketkeepers"
            elif b_style == "Spin":
                code, label = f"{prefix}SP{rnd_num}", f"{cap_label} Spin Bowlers"
            else:
                code, label = f"{prefix}FA{rnd_num}", f"{cap_label} Fast Bowlers"
            entry["auctionSet"] = f"{label} ({code})"

    dataset = {
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "seasons": seasons_meta,
        "players": sorted(players_registry.values(), key=lambda p: p["id"]),
        "auctionPools": auction_pools,
        "previousSeasonSquads": previous_season_squads,
    }

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(dataset, f, ensure_ascii=False, indent=2)

    print(f"Generated {OUT_PATH}")
    print(f"  Players: {len(dataset['players'])}")
    print(f"  Auction Pool Entries (2008-2026): {len(dataset['auctionPools'])}")
    print(f"  Previous Season Squad Entries (2009-2026): {len(dataset['previousSeasonSquads'])}")
    return dataset


if __name__ == "__main__":
    build_dataset()
