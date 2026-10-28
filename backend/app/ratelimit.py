import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request

_hits: dict[str, deque] = defaultdict(deque)


def limit(request: Request, bucket: str, max_hits: int, per_seconds: int, message: str) -> None:
    """Simple in-memory limiter (one API process). Enough for the pilot."""
    ip = request.client.host if request.client else "unknown"
    key = f"{bucket}:{ip}"
    now = time.monotonic()
    window = _hits[key]
    while window and now - window[0] > per_seconds:
        window.popleft()
    if len(window) >= max_hits:
        raise HTTPException(status_code=429, detail=message)
    window.append(now)


def reset() -> None:
    _hits.clear()
