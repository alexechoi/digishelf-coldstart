import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from . import auctions, creem, listing_checks, listing_images, retire_seed_data, templates, village_art
from .db import get_db
from .market import estimate_floor, router
from .owner_routes import router as owner_router
from .owner_bids import router as owner_bid_router
from .products import router as product_router
from .specialists import router as specialist_router
from .card_routes import router as card_router
from .worker.run import start_in_background


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    retire_seed_data.retire(get_db())
    worker_stop = start_in_background()  # provisions queued DigiSelves when WORKER_ENABLED=true
    image_stop = listing_images.start(get_db)
    payment_stop = creem.start_reconciler(get_db)
    closer_stop = auctions.start_closer(get_db, estimate_floor)  # ends auction rounds on time
    checks_stop = listing_checks.start(get_db)
    template_stop = templates.start(get_db())
    yield
    template_stop.set()
    checks_stop.set()
    closer_stop.set()
    image_stop.set()
    payment_stop.set()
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
app.include_router(owner_router)
app.include_router(owner_bid_router)
app.include_router(card_router)
app.include_router(specialist_router)
app.include_router(templates.router)
app.include_router(product_router)
app.include_router(listing_images.router)
app.include_router(village_art.router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready")
def ready():
    try:
        get_db().one("SELECT 1")
    except Exception:
        return JSONResponse({"status": "unavailable"}, status_code=503, headers={"Cache-Control": "no-store"})
    return JSONResponse({"status": "ok", "release": os.getenv("APP_RELEASE", "development")}, headers={"Cache-Control": "no-store"})
