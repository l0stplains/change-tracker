# Website Change Tracker

Track webpages on a schedule and review only the updates that match what you care about. Describe what to watch for in plain language (and optionally attach a `CV.pdf` or short profile notes), and an LLM summarizes each change with quotes from the page while keeping every snapshot and diff in history.

![Updates inbox](docs/screenshots/updates.png)

## Features

- Plain-language watch preferences with starter templates for job openings, price drops, and restocks.
- Reusable profiles with server-side `CV.pdf` text extraction so updates are evaluated against your background.
- Two-tier inbox that highlights priority matches while quietly storing less relevant and informational changes.
- Direct quotes from the changed page, readable Added/Removed change blocks, and version history.
- Unchanged pages stop at a `SHA-256` hash check with zero LLM calls; failed analyses still keep the snapshot and diff for retry.
- In-app updates, optional email alerts (Resend or SMTP), and Discord or custom webhook notifications.

<table>
  <tr>
    <td><img src="docs/screenshots/detail.png" alt="Update detail with quoted text and page changes" /></td>
    <td><img src="docs/screenshots/watch-flow.png" alt="Step-by-step Watch a page flow" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Summary, quoted text, and readable page changes</sub></td>
    <td align="center"><sub>3-step setup with starter templates</sub></td>
  </tr>
</table>

## Quickstart

Requires Docker with the Compose plugin.

```bash
cp .env.example .env
# Set LLM_API_KEY and JWT_SECRET in .env
docker compose up -d --build
```

Open **http://localhost:8080** and create an account.

## LLM configuration

Uses any OpenAI-compatible Chat Completions API. Update `.env` to switch providers:

| Provider | `LLM_BASE_URL` | `LLM_MODEL` |
| --- | --- | --- |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/` | `gemini-3.5-flash-lite` |
| OpenRouter | `https://openrouter.ai/api/v1` | `google/gemini-2.5-flash` |

See [.env.example](.env.example) for database, email, webhook, and worker options.

## Demo Lab

Built-in mock career board and product pages are included for local testing and live demos:

1. Sign in, open the top-right account menu, and select **Demo Lab**.
2. Click **Track this page** on **Career Board** or **Product Page** to capture the baseline snapshot.
3. Flip a toggle (add a matching role or enable the flash promo) and click **Check now**.
4. Open **Updates** to inspect the summary, quote, and diff.

## Stack & deployment

- **Frontend:** React, TypeScript, Vite, Tailwind CSS (served statically by Caddy)
- **Backend & worker:** FastAPI, SQLAlchemy, Alembic, PostgreSQL 16 (`SKIP LOCKED` queue), `httpx` with lazy Playwright fallback
- **VPS deploy:** Configured for a 2 GB RAM Ubuntu VPS with automatic HTTPS via Caddy. See [deploy/VPS_DEPLOY.md](deploy/VPS_DEPLOY.md).
