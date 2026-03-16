# Racemake — Product Engineer Challenge

PitGPT telemetry analysis pipeline and API. Two challenges: easy (debug + extend existing pipeline) and hard (build API from raw telemetry data).

## Setup

```bash
bun install
```

## Easy Challenge

Telemetry analysis pipeline — sector comparison, issue detection, coaching output.

- **Level 1** — Bug fix: sort order in `analyzeLap` (ascending → descending)
- **Level 2** — Stint analysis: multi-lap trend detection (worsening traction, early lift compensation)
- **Level 3** — Scaling notes in `docs/level-3-scaling.md`

```bash
bun run easy-challenge.ts
```

## Hard Challenge

Bun/Hono API for raw telemetry ingestion and lap analysis.

```bash
bun run hard-challenge.ts
```

### Endpoints

```bash
# Ingest telemetry (166 frames → 3 complete laps)
curl -X POST http://localhost:3000/ingest \
  -H "Content-Type: application/json" \
  -d '<telemetry JSON>'

# Lap summaries (time, sectors, speed)
curl http://localhost:3000/laps

# Analysis (best/worst lap, issue detection, coaching)
curl http://localhost:3000/analysis
```

### Edge cases handled
- Out-lap excluded (starts mid-track)
- Incomplete lap excluded (doesn't reach pos ~1.0)
- Stationary frames filtered (speed < 5, position unchanged)
- Input validation via Zod

## Tests

```bash
bun test
```

29 tests across both challenges — issue detection, lap analysis, stint trends, stationary filtering, lap completeness checks.

## Tech

TypeScript, Bun, Hono, Zod
