"""Trades the company covers. Codes are stored in the database; labels are for display."""

TRADES: dict[str, dict[str, str]] = {
    "hvac": {"en": "HVAC / AC", "es": "Aire acondicionado"},
    "electrical": {"en": "Electrical", "es": "Electricidad"},
    "plumbing": {"en": "Plumbing", "es": "Plomería"},
    "water": {"en": "Water mitigation", "es": "Mitigación de agua"},
    "mold": {"en": "Mold mitigation", "es": "Mitigación de moho"},
}

# Florida (DBPR) requires a license for these trades. Hard rule, no exceptions.
# Water mitigation has no state license (the industry uses IICRC certification), so it isn't here.
LICENSED_TRADES = {"hvac", "electrical", "plumbing", "mold"}

# Florida (DBPR) license classes accepted for each licensed trade. A license number always
# starts with its class code, e.g. EC13008123, CFC1428765, CAC1819944, RA0067120.
LICENSE_TYPES = {
    "electrical": {"EC": "Certified Electrical Contractor", "ER": "Registered Electrical Contractor"},
    "plumbing": {"CFC": "Certified Plumbing Contractor", "RF": "Registered Plumbing Contractor"},
    "hvac": {
        "CAC": "Certified Air Conditioning Contractor",
        "CMC": "Certified Mechanical Contractor",
        "RA": "Registered Air Conditioning Contractor",
        "RM": "Registered Mechanical Contractor",
    },
    # Only remediators: a Mold Assessor (MRSA) license allows inspecting and testing, not removal.
    "mold": {"MRSR": "Mold Remediator"},
}

# Mold numbers are short: DBPR drops the leading zeros (0000004 becomes MRSR4), so they run
# 1 to 4 digits where contractor numbers run 5 to 8. Range per class; everything else is 5-8.
NUMBER_DIGITS = {"MRSR": (1, 5)}
SHORT_NUMBER_CLASSES = set(NUMBER_DIGITS)


def license_example(code: str) -> str:
    return f"{code}1234" if code in SHORT_NUMBER_CLASSES else f"{code}1234567"

# Where the owner checks a license before verifying it.
DBPR_LOOKUP_URL = "https://www.myfloridalicense.com/"


def trade_label(code: str, lang: str = "en") -> str:
    return TRADES.get(code, {}).get(lang, code)
