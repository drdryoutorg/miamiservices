"""Trades the company covers. Codes are stored in the database; labels are for display."""

TRADES: dict[str, dict[str, str]] = {
    "hvac": {"en": "HVAC / AC", "es": "Aire acondicionado"},
    "electrical": {"en": "Electrical", "es": "Electricidad"},
    "plumbing": {"en": "Plumbing", "es": "Plomería"},
    "water": {"en": "Water mitigation", "es": "Mitigación de agua"},
    "mold": {"en": "Mold mitigation", "es": "Mitigación de moho"},
}

# Florida (DBPR) requires a license for these trades. Hard rule, no exceptions.
LICENSED_TRADES = {"hvac", "electrical", "plumbing"}

# Common Florida license classes, offered as suggestions in the dispatch board.
LICENSE_TYPE_SUGGESTIONS = {
    "electrical": ["EC (Certified Electrical Contractor)", "ER (Registered Electrical Contractor)"],
    "plumbing": ["CFC (Certified Plumbing Contractor)", "RF (Registered Plumbing Contractor)"],
    "hvac": [
        "CAC (Certified Air Conditioning Contractor)",
        "CMC (Certified Mechanical Contractor)",
        "RA (Registered Air Conditioning Contractor)",
        "RM (Registered Mechanical Contractor)",
    ],
}


def trade_label(code: str, lang: str = "en") -> str:
    return TRADES.get(code, {}).get(lang, code)
