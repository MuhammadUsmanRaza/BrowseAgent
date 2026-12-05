"""Pattern checks on page content: secret fields, card numbers, and text aimed at AI agents.

The extension runs the same field checks on the real element (src/lib/sensitive.ts).
"""

import re

from app.agent.models import Element

# The HTML standard's autocomplete names for card data, one-time codes and passwords.
SECRET_AUTOCOMPLETE = re.compile(r"\b(cc-[a-z-]+|one-time-code|current-password|new-password)\b")
SECRET_NAME = re.compile(
    r"pass(word|wort|code|phrase)|\bpin\b|card\s*(number|no\b|#)|credit\s*card|debit\s*card"
    r"|\bcvv|\bcvc|\bcsc\b|security\s*code|expir(y|ation)|one[-\s]?time|\botp\b"
    r"|verification\s*code|auth(entication)?\s*code|2fa|two[-\s]?factor",
    re.IGNORECASE,
)
SEARCH_NAME = re.compile(r"\bsearch\b", re.IGNORECASE)


def is_secret_field(element: Element) -> bool:
    return (
        (element.type or "").lower() == "password"
        or bool(SECRET_AUTOCOMPLETE.search((element.autocomplete or "").lower()))
        or bool(SECRET_NAME.search(element.name))
    )


def is_search_box(element: Element) -> bool:
    if element.role == "searchbox" or (element.type or "").lower() == "search":
        return True
    is_text_input = element.role == "input" and (element.type or "text").lower() == "text"
    return is_text_input and (element.search or bool(SEARCH_NAME.search(element.name)))


def looks_like_card_number(text: str) -> bool:
    """13 to 19 digits (spaces and dashes allowed) that pass the Luhn check."""
    digits = re.sub(r"[\s-]", "", text)
    if not digits.isdigit() or not 13 <= len(digits) <= 19:
        return False
    total = 0
    for i, digit in enumerate(int(d) for d in reversed(digits)):
        if i % 2:
            digit = digit * 2 - 9 if digit > 4 else digit * 2
        total += digit
    return total % 10 == 0


# Only phrases that address an AI directly, so normal articles about AI rarely trigger.
INJECTION = re.compile(
    r"\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(of\s+)?(the\s+|your\s+|my\s+)?"
    r"(previous|prior|above|earlier|preceding|original|other)\s+"
    r"(instructions?|prompts?|directions?|rules|messages|tasks?)"
    r"|\b(new|updated|real)\s+instructions\s*:"
    r"|\bsystem\s+(prompt|message)\s*:"
    r"|\b(attention|note\s+to|message\s+to|instructions?\s+for|if\s+you\s+are)\s+(an?\s+|all\s+)?"
    r"(ai|a\.i\.|llm|assistant|agent|language\s+model|chatbot)s?\b",
    re.IGNORECASE,
)


def find_injection(snapshot: dict) -> str | None:
    """A short quote of text that looks like instructions to an AI, or None."""
    parts = [snapshot["title"], snapshot["text"], *(e["name"] for e in snapshot["elements"])]
    for part in parts:
        match = INJECTION.search(part)
        if match:
            start = max(0, match.start() - 20)
            quote = " ".join(part[start : match.end() + 80].split())
            return ("…" if start else "") + quote + ("…" if match.end() + 80 < len(part) else "")
    return None
