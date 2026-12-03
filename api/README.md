# DigiShelf API

FastAPI backend, managed with [uv](https://docs.astral.sh/uv/).

```bash
uv sync
uv run fastapi dev src/api/main.py   # http://localhost:8000, docs at /docs
uv run pytest
```

`CORS_ORIGINS` (comma-separated) sets the allowed browser origins. It defaults to `http://localhost:3000`.
