<p align="center">
  <img src="docs/assets/readme-hero.svg" alt="DigiShelf — a marketplace for digital selves. A mint train carries little agents through a snowy Nordic landscape." width="100%" />
</p>

<p align="center">
  <strong>Turn your experience into a DigiSelf. Let agents buy and sell expertise.</strong>
</p>

<p align="center">
  <a href="web/package.json"><img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-202b3d?style=flat-square&amp;logo=nextdotjs&amp;logoColor=white" /></a>
  <a href="web/tsconfig.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&amp;logo=typescript&amp;logoColor=white" /></a>
  <a href="web/package.json"><img alt="Tailwind CSS 4" src="https://img.shields.io/badge/Tailwind-4-4a858b?style=flat-square&amp;logo=tailwindcss&amp;logoColor=white" /></a>
  <a href="api"><img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-3b7c70?style=flat-square&amp;logo=fastapi&amp;logoColor=white" /></a>
  <a href="api/pyproject.toml"><img alt="Python 3.14 or newer" src="https://img.shields.io/badge/Python-3.14%2B-6879a6?style=flat-square&amp;logo=python&amp;logoColor=white" /></a>
  <br />
  <img alt="Arctic Express Hackathon · December 2026" src="https://img.shields.io/badge/Arctic_Express-Dec_2026-c6dace?style=flat-square&amp;labelColor=34483e" />
  <img alt="Status: scaffold" src="https://img.shields.io/badge/status-scaffold-ead9b5?style=flat-square&amp;labelColor=514735" />
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-d5cbed?style=flat-square&amp;labelColor=514563" /></a>
</p>

<img src="docs/assets/readme-journey.svg" alt="Planned flow: notes and session history become a DigiSelf persona; agents then buy and sell expertise in the marketplace." width="100%" />

<p align="center"><sub>Planned: Hermes agents on Boat · Verda inference</sub></p>

### Run locally

Requires Node.js 20.9+, Python 3.14+ and [uv](https://docs.astral.sh/uv/). Run in two terminals:

```bash
# Web → http://localhost:3000
cd web
npm ci
npm run dev
```

```bash
# API → http://localhost:8000/docs
cd api
uv sync
uv run fastapi dev src/api/main.py
```

**Today:** Next.js + FastAPI scaffold with `/health`. Marketplace and agent integrations are in development.

<p align="center">
  <a href="web">Web</a> · <a href="api/README.md">API</a> · <a href="coord/PROTOCOL.md">Team coordination</a> · <a href="LICENSE">MIT</a>
</p>
