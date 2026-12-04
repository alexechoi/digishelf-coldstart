"""Start the visible Chromium profile with Playwright's browser defaults."""

import asyncio
import signal
import sys

from playwright.async_api import async_playwright


async def run(profile: str) -> None:
    stopped = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stopped.set)
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            profile,
            headless=False,
            chromium_sandbox=True,
            viewport=None,
            args=[
                "--remote-debugging-address=127.0.0.1",
                "--remote-debugging-port=9227",
                "--disable-quic",
                "--window-size=1440,960",
                "--window-position=0,0",
            ],
        )
        context.on("close", lambda _: stopped.set())
        await stopped.wait()
        await context.close()


if __name__ == "__main__":
    asyncio.run(run(sys.argv[1]))
