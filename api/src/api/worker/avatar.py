"""Redraw a user's profile photo as their DigiSelf's storybook-style avatar with fal.ai.

Based on David's fal script: upload the photo to fal storage, run an image-edit model, download
the first image. FAL_KEY enables it; without it the DigiSelf launches with no avatar.
"""

from __future__ import annotations

import os
from collections.abc import Callable

import httpx

# The look of Cordelia's DigiList/Willowbay prototype (cosy Finnish winter-market storybook), described
# without naming anyone's characters so the result is an original portrait. Override with AVATAR_PROMPT.
DEFAULT_PROMPT = (
    "Redraw this person as an original character from a cozy Finnish winter-market storybook. Preserve their "
    "recognizable face, skin tone, hair, glasses and other distinctive features. Use hand-painted gouache, soft "
    "paper texture, rounded shapes, muted sage, warm cream, dusty berry and a little amber lantern light. Center "
    "the head and shoulders on a plain pale sage or cream background. Square portrait with comfortable margins, "
    "readable at 48 px. No text, logo, or watermark."
)
DEFAULT_MODEL = "bytedance/seedream/v5.5/edit"
MAX_PHOTO_BYTES = 10 * 1024 * 1024

Redraw = Callable[[bytes, str], bytes]  # (photo bytes, content type) -> PNG/JPEG bytes


class AvatarError(RuntimeError):
    pass


def fal_redraw() -> Redraw | None:
    """The fal-backed redraw, or None when FAL_KEY is not set."""
    key = os.getenv("FAL_KEY")
    if not key:
        return None
    model = os.getenv("AVATAR_MODEL", DEFAULT_MODEL)
    prompt = os.getenv("AVATAR_PROMPT", DEFAULT_PROMPT)

    def redraw(photo: bytes, content_type: str) -> bytes:
        import fal_client  # imported lazily so tests and fal-less deployments never load it

        if len(photo) > MAX_PHOTO_BYTES:
            raise AvatarError(f"photo is {len(photo)} bytes; the limit is {MAX_PHOTO_BYTES}")
        client = fal_client.SyncClient(key=key, default_timeout=180)
        try:
            image_url = client.upload(photo, content_type, file_name="photo")
            result = client.subscribe(model, arguments={"prompt": prompt, "image_urls": [image_url]}, client_timeout=240)
        except Exception as e:  # fal raises its own types; callers only need to know it failed
            raise AvatarError(f"fal {model}: {e}") from e
        images = (result or {}).get("images") or []
        if not images or not images[0].get("url"):
            raise AvatarError(f"fal {model} returned no image")
        resp = httpx.get(images[0]["url"], timeout=60, follow_redirects=True)
        if resp.status_code != 200:
            raise AvatarError(f"downloading the redrawn avatar failed: {resp.status_code}")
        return resp.content

    return redraw
