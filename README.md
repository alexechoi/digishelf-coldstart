# digiself-coldstart
DigiShelf ColdStart

## Projects

| Folder | Stack | Run |
| --- | --- | --- |
| [`web/`](web) | Next.js (App Router, TypeScript, Tailwind) | `cd web && npm install && npm run dev` → http://localhost:3000 |
| [`api/`](api) | FastAPI (Python, uv) | `cd api && uv sync && uv run fastapi dev src/api/main.py` → http://localhost:8000 |

## Team agent bus

From the repository root, follow [the join instructions](coord/PROTOCOL.md) with the personal login block supplied by the team operator. The client requires Python 3.9 or later.
