"""One paid Fal queue POST; SDK retry behavior is restricted to safe reads.

Queue contract: https://fal.ai/docs/api-reference/inference-api/queue/submit
fal-client 1.0.3 retries submit POST internally and has no retry-disable option.
Never pass paid submissions through that method after an uncertain response.
"""
from __future__ import annotations

import re
from typing import Any
import httpx
import fal_client


def submit_once(key: str, model: str, arguments: dict[str, Any], *, timeout: float,
                http: httpx.Client | None = None, headers: dict[str, str] | None = None) -> str:
    if (not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.-]+){1,6}',model)
            or any(part in ('.','..') for part in model.split('/'))):
        raise ValueError('Invalid Fal model endpoint')
    url = 'https://queue.fal.run/' + model
    request_headers = {**(headers or {}),'Authorization':'Key '+key}
    def post(client: httpx.Client) -> str:
        response = client.post(url,json=arguments,headers=request_headers,timeout=timeout,follow_redirects=False)
        response.raise_for_status()
        identity = response.json().get('request_id')
        if not isinstance(identity,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,200}',identity):
            raise ValueError('Fal returned no durable request identity')
        return identity
    if http is not None:
        return post(http)
    # No automatic retries or backup-domain transport, including connect errors.
    with httpx.Client(transport=httpx.HTTPTransport(retries=0),follow_redirects=False) as client:
        return post(client)


class QueueClient:
    def __init__(self, key: str, default_timeout: float = 20, *, http: httpx.Client | None = None):
        self.key = key
        self.default_timeout = default_timeout
        self.http = http
        self.sdk = fal_client.SyncClient(key=key,default_timeout=default_timeout)

    def submit(self, model: str, arguments: dict[str, Any]):
        identity = submit_once(self.key,model,arguments,timeout=self.default_timeout,http=self.http)
        # Constructing this handle performs no request; subsequent SDK calls are GETs.
        return self.sdk.get_handle(model,identity)

    def get_handle(self, model: str, request_id: str):
        return self.sdk.get_handle(model,request_id)


# Preserve the SDK's public upload/subscribe interface and its existing bounded
# subscription wait. Only paid queue submission is replaced; SDK handle polling
# remains GET-only and can retain safe retries.

class SingleAttemptClient(fal_client.SyncClient):
    def submit(self, application, arguments, *, path='', hint=None, webhook_url=None,
               priority=None, headers=None, start_timeout=None):
        if hint is not None or webhook_url is not None or priority is not None:
            raise ValueError('This Fal adapter supports ordinary queue submissions only')
        if not self.key:
            raise ValueError('Fal queue submission requires an API key')
        model = application + '/' + path.lstrip('/') if path else application
        request_headers = dict(headers or {})
        if start_timeout is not None:
            request_headers['X-Fal-Request-Timeout'] = str(start_timeout)
        identity = submit_once(self.key,model,arguments,timeout=self.default_timeout,headers=request_headers)
        return self.get_handle(application,identity)
