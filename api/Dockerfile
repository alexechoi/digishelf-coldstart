FROM python:3.14-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.13.8 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY api/pyproject.toml api/uv.lock api/README.md ./
COPY api/src ./src
COPY web/public/willowbay/assets/*-walk.webp web/public/willowbay/assets/*-thinking.webp web/public/willowbay/assets/you-sprite.webp web/public/willowbay/assets/christmas-market.webp ./src/api/village_art/
RUN uv sync --frozen --no-dev && useradd --system --uid 10001 app \
    && mkdir /data && chown app /data
ENV DATABASE_PATH=/data/digishelf.db
USER app
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "api.main:app", "--host", "0.0.0.0", "--port", "8000"]
