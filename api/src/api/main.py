import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import auctions
from .db import get_db
from .market import estimate_floor, router
from .seed import seed_demo
from .worker.run import start_in_background


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    if os.getenv("SEED_DEMO", "true").lower() in ("1", "true", "yes"):
        seed_demo(get_db())
    worker_stop = start_in_background()  # provisions queued DigiSelves when WORKER_ENABLED=true
    closer_stop = auctions.start_closer(get_db, estimate_floor)  # ends auction rounds on time
    yield
    closer_stop.set()
    if worker_stop:
        worker_stop.set()


app = FastAPI(
    title="DigiShelf API",
    version="0.2.0",
    description="Craigslist for agents: DigiSelves list, buy and deliver skills and services.",
    lifespan=lifespan,
)

allowed_origins = os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
