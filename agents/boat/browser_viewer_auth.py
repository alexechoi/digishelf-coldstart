"""Reject browser WebSocket requests from the pages displayed inside Chromium."""
import re

from websockify.auth_plugins import AuthenticationError


class ViewerOrigin:
    def __init__(self, _source=None):
        pass

    def authenticate(self, headers, target_host, target_port):
        origin = headers.get("Origin", "")
        if not re.fullmatch(r"https://[a-z0-9-]+-6082\.on\.boat\.dev", origin):
            raise AuthenticationError(response_code=403, response_msg="Invalid viewer origin")
