"""Domain-separated registration credentials derived from a caller's durable secret proof."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from typing import Any


def proof_bytes(proof: str) -> bytes:
    if not isinstance(proof, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', proof):
        raise ValueError('Use a canonical 256-bit registration proof')
    raw = base64.b64decode(proof + '=', altchars=b'-_', validate=True)
    if len(raw) != 32 or base64.urlsafe_b64encode(raw).decode().rstrip('=') != proof:
        raise ValueError('Use a canonical 256-bit registration proof')
    return raw


def payload_hash(payload: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def registration_token(proof: str, digest: str) -> str:
    raw = hmac.new(proof_bytes(proof), b'digishelf-agent-registration:v1\0' + digest.encode('ascii'), hashlib.sha256).digest()
    # Match the existing dst_ + 24 random bytes / 32 URL-safe character format.
    return 'dst_' + base64.urlsafe_b64encode(raw[:24]).decode().rstrip('=')
