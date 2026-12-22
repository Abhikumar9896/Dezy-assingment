# StrataMap — Real-Time Crowdsourced Digital Mapping Platform

A full-stack, real-time crowdsourced digital mapping platform built with **Node.js, TypeScript, Express, PostgreSQL + PostGIS, Redis (Streams + Pub/Sub + Cache), Uber H3, WebSockets, and React + Leaflet**.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete system design, data model, consistency model, and scaling strategy.

## Project Structure

```text
├── docker-compose.yml          # PostgreSQL 16 + PostGIS 3.4 & Redis 7
├── db/init.sql                 # PostGIS schema, GIST indexes, version audit log
├── backend/
│   ├── src/shared/             # Config, Zod schemas, H3 helpers, DB/Redis clients, logger
│   ├── src/api/                # Express gateway, JWT auth, rate limit, spatial & history APIs, WS
│   ├── src/worker/             # Redis Streams consumer, consensus engine, TTL expiry, XAUTOCLAIM
│   ├── src/simulator/          # 12-vehicle fleet simulator (offline buffer, conflicts, duplicates)
│   └── src/integration/        # End-to-end pipeline integration tests
└── frontend/                   # React + Vite + Leaflet live operations console
```

## Quick Start

### 1. Start Infrastructure (Postgres + PostGIS & Redis)
```bash
docker compose up -d
```

### 2. Install & Build Backend
```bash
cd backend
npm install
npm run build
```

### 3. Run Unit & End-to-End Tests
```bash
cd backend
npm test
```

### 4. Start All Services (in separate terminals)
```bash
# Terminal 1: API & WebSocket Server (port 4000)
cd backend && npm run dev:api

# Terminal 2: Correlation & Consensus Worker
cd backend && npm run dev:worker

# Terminal 3: Vehicle Fleet Simulator
cd backend && npm run dev:sim

# Terminal 4: React Operations Dashboard (port 5173)
cd frontend && npm install && npm run dev
```

> **Port conflict?** If something else already listens on `4000`, run everything on a
> different port instead — all services read `PORT` from the environment:
> ```bash
> cd backend && PORT=4100 npm run dev:api      # API + WS on 4100
> cd backend && PORT=4100 npm run dev:worker
> cd backend && PORT=4100 npm run dev:sim      # simulator follows PORT
> cd frontend && VITE_API_URL=http://localhost:4100 VITE_WS_URL=ws://localhost:4100/ws npm run dev
> ```

Open **http://localhost:5173** to inspect live moving vehicles, H3 spatial cells, confidence scores, and feature audit trails.

### Configuration

Copy `.env.example` to `backend/.env` and adjust values as needed. `JWT_SECRET`
must be set explicitly in production — the API refuses to start without it when
`NODE_ENV=production`.

WebSocket connections (simulator and dashboard) authenticate with a JWT issued by
`POST /api/v1/auth/token`; the dashboard requests a `role: "dashboard"` token
automatically, so no manual steps are required.

