import { Hono } from "hono";
import { z } from "zod/v4";
import { telemetry, type TelemetryFrame } from "./hard-chellange";

// ============================================================
// TYPES & VALIDATION
// ============================================================

const TelemetryFrameSchema = z.object({
    ts: z.number().min(0),
    lap: z.number().int().min(0),
    pos: z.number().min(0).max(1),
    spd: z.number().min(0),
    thr: z.number().min(0).max(1),
    brk: z.number().min(0).max(1),
    str: z.number().min(-1).max(1),
    gear: z.number().int().min(0),
    rpm: z.number().min(0),
    tyres: z.object({
        fl: z.number(),
        fr: z.number(),
        rl: z.number(),
        rr: z.number(),
    }),
});

const IngestSchema = z.array(TelemetryFrameSchema).min(1);

interface SectorSummary {
    sector: number;
    time: number;
}

interface LapSummary {
    lapNumber: number;
    lapTime: number;
    sectors: SectorSummary[];
    avgSpeed: number;
    maxSpeed: number;
}

type Issue = "heavy_braking" | "low_throttle" | "tyre_overheat" | "inconsistency";

interface AnalysisOutput {
    bestLap: { lapNumber: number; lapTime: number };
    worstLap: { lapNumber: number; lapTime: number; delta: number };
    problemSector: number;
    issue: Issue;
    coachingMessage: string;
}

// ============================================================
// STORE
// ============================================================

let frames: TelemetryFrame[] = [];

// ============================================================
// PROCESSING
// ============================================================

const SECTOR_BOUNDARIES = [0.333, 0.667, 1.0];

export function isStationary(frame: TelemetryFrame, prev: TelemetryFrame | null): boolean {
    if (frame.spd >= 5) return false;
    if (!prev) return true;
    return Math.abs(frame.pos - prev.pos) < 0.001;
}

export function filterStationary(raw: TelemetryFrame[]): TelemetryFrame[] {
    const result: TelemetryFrame[] = [];
    for (let i = 0; i < raw.length; i++) {
        if (!isStationary(raw[i], i > 0 ? raw[i - 1] : null)) {
            result.push(raw[i]);
        }
    }
    return result;
}

function groupByLap(filtered: TelemetryFrame[]): Map<number, TelemetryFrame[]> {
    const laps = new Map<number, TelemetryFrame[]>();
    for (const frame of filtered) {
        if (!laps.has(frame.lap)) laps.set(frame.lap, []);
        laps.get(frame.lap)!.push(frame);
    }
    return laps;
}

export function isOutLap(lapFrames: TelemetryFrame[]): boolean {
    return lapFrames[0].pos > 0.05;
}

export function isIncompleteLap(lapFrames: TelemetryFrame[]): boolean {
    return lapFrames[lapFrames.length - 1].pos < 0.9;
}

export function getCompleteLaps(laps: Map<number, TelemetryFrame[]>): Map<number, TelemetryFrame[]> {
    const complete = new Map<number, TelemetryFrame[]>();
    for (const [num, lapFrames] of laps) {
        if (isOutLap(lapFrames) || isIncompleteLap(lapFrames)) continue;
        complete.set(num, lapFrames);
    }
    return complete;
}

function getSectorNumber(pos: number): number {
    if (pos < SECTOR_BOUNDARIES[0]) return 1;
    if (pos < SECTOR_BOUNDARIES[1]) return 2;
    return 3;
}

function splitIntoSectors(lapFrames: TelemetryFrame[]): Map<number, TelemetryFrame[]> {
    const sectors = new Map<number, TelemetryFrame[]>();
    for (const frame of lapFrames) {
        const s = getSectorNumber(frame.pos);
        if (!sectors.has(s)) sectors.set(s, []);
        sectors.get(s)!.push(frame);
    }
    return sectors;
}

function computeLapTime(lapFrames: TelemetryFrame[], allLaps: Map<number, TelemetryFrame[]>): number {
    // Use first frame of next lap if available, otherwise last frame of this lap
    const nextLapNum = lapFrames[0].lap + 1;
    const nextLap = allLaps.get(nextLapNum);
    if (nextLap && nextLap.length > 0) {
        return nextLap[0].ts - lapFrames[0].ts;
    }
    return lapFrames[lapFrames.length - 1].ts - lapFrames[0].ts;
}

function computeSectorTimes(lapFrames: TelemetryFrame[]): SectorSummary[] {
    const sectors = splitIntoSectors(lapFrames);
    const sectorNums = [...sectors.keys()].sort((a, b) => a - b);
    const summaries: SectorSummary[] = [];

    for (let i = 0; i < sectorNums.length; i++) {
        const sector = sectorNums[i];
        const sectorFrames = sectors.get(sector)!;
        const start = sectorFrames[0].ts;

        // End = first frame of next sector, or last frame of lap for final sector
        const nextSector = sectorNums[i + 1];
        const end = nextSector
            ? sectors.get(nextSector)![0].ts
            : sectorFrames[sectorFrames.length - 1].ts;

        summaries.push({ sector, time: +(end - start).toFixed(3) });
    }

    return summaries;
}

function computeLapSummary(
    lapNum: number,
    lapFrames: TelemetryFrame[],
    allLaps: Map<number, TelemetryFrame[]>
): LapSummary {
    const speeds = lapFrames.map((f) => f.spd);
    return {
        lapNumber: lapNum,
        lapTime: +computeLapTime(lapFrames, allLaps).toFixed(3),
        sectors: computeSectorTimes(lapFrames),
        avgSpeed: +(speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(1),
        maxSpeed: Math.max(...speeds),
    };
}

// ============================================================
// ANALYSIS
// ============================================================

function stddev(values: number[]): number {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
    return Math.sqrt(variance);
}

export function detectIssue(sectorFrames: TelemetryFrame[]): { issue: Issue; details: string } {
    // Check tyre overheat — any tyre temp > 110
    let peakTemp = 0;
    let hasOverheat = false;
    for (const f of sectorFrames) {
        const { fl, fr, rl, rr } = f.tyres;
        const maxTemp = Math.max(fl, fr, rl, rr);
        if (maxTemp > 110) hasOverheat = true;
        if (maxTemp > peakTemp) peakTemp = maxTemp;
    }
    if (hasOverheat) {
        return {
            issue: "tyre_overheat",
            details: `Tyre temps peaking at ${peakTemp}°C — fronts are overheating`,
        };
    }

    // Check heavy braking — brake > 0.8 while speed > 200
    for (const f of sectorFrames) {
        if (f.brk > 0.8 && f.spd > 200) {
            return {
                issue: "heavy_braking",
                details: `Braking at ${(f.brk * 100).toFixed(0)}% with ${f.spd.toFixed(0)} km/h — too much speed into the zone`,
            };
        }
    }

    // Check low throttle — avg throttle < 0.6
    const avgThrottle = sectorFrames.reduce((s, f) => s + f.thr, 0) / sectorFrames.length;
    if (avgThrottle < 0.6) {
        return {
            issue: "low_throttle",
            details: `Average throttle only ${(avgThrottle * 100).toFixed(0)}% through the sector`,
        };
    }

    // Check inconsistency — speed stddev > 40
    const speedStddev = stddev(sectorFrames.map((f) => f.spd));
    if (speedStddev > 40) {
        return {
            issue: "inconsistency",
            details: `Speed variance too high (stddev ${speedStddev.toFixed(1)} km/h) — inconsistent pace`,
        };
    }

    return {
        issue: "low_throttle",
        details: "General time loss through sector",
    };
}

function generateCoachingMessage(
    issue: Issue,
    problemSector: number,
    delta: number,
    details: string
): string {
    const d = delta.toFixed(3);
    switch (issue) {
        case "tyre_overheat":
            return `Sector ${problemSector} is killing your lap — ${d}s lost. ${details}. You're asking too much of the rubber. Smooth inputs on exit, let the tyres breathe.`;
        case "heavy_braking":
            return `Sector ${problemSector}, ${d}s off. ${details}. You're arriving too hot. Brake earlier, trail it in, find the time on exit.`;
        case "low_throttle":
            return `You're leaving ${d}s in sector ${problemSector}. ${details}. Get on the power earlier — the car can take it.`;
        case "inconsistency":
            return `Sector ${problemSector} is messy — ${d}s gone. ${details}. Settle the car, commit to your line. Smooth is fast.`;
    }
}

function buildAnalysis(lapSummaries: LapSummary[], completeLaps: Map<number, TelemetryFrame[]>): AnalysisOutput {
    const sorted = [...lapSummaries].sort((a, b) => a.lapTime - b.lapTime);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    const delta = +(worst.lapTime - best.lapTime).toFixed(3);

    // Find worst sector in worst lap
    const worstLapFrames = completeLaps.get(worst.lapNumber)!;
    const sectors = splitIntoSectors(worstLapFrames);

    // Compare sector times to best lap
    const bestLapFrames = completeLaps.get(best.lapNumber)!;
    const bestSectors = computeSectorTimes(bestLapFrames);
    const worstSectors = computeSectorTimes(worstLapFrames);

    let worstSectorNum = 1;
    let worstSectorDelta = -Infinity;
    for (const ws of worstSectors) {
        const bs = bestSectors.find((s) => s.sector === ws.sector);
        if (bs) {
            const sectorDelta = ws.time - bs.time;
            if (sectorDelta > worstSectorDelta) {
                worstSectorDelta = sectorDelta;
                worstSectorNum = ws.sector;
            }
        }
    }

    const problemFrames = sectors.get(worstSectorNum)!;
    const { issue, details } = detectIssue(problemFrames);
    const coachingMessage = generateCoachingMessage(issue, worstSectorNum, worstSectorDelta, details);

    return {
        bestLap: { lapNumber: best.lapNumber, lapTime: best.lapTime },
        worstLap: { lapNumber: worst.lapNumber, lapTime: worst.lapTime, delta },
        problemSector: worstSectorNum,
        issue,
        coachingMessage,
    };
}

// ============================================================
// ROUTES
// ============================================================

const app = new Hono();

app.post("/ingest", async (c) => {
    const body = await c.req.json();
    const parsed = IngestSchema.safeParse(body);

    if (!parsed.success) {
        return c.json({ error: "Invalid telemetry data", details: parsed.error.message }, 400);
    }

    frames = parsed.data as TelemetryFrame[];

    const filtered = filterStationary(frames);
    const laps = groupByLap(filtered);
    const complete = getCompleteLaps(laps);

    return c.json({ laps: complete.size, frames: frames.length });
});

app.get("/laps", (c) => {
    if (frames.length === 0) {
        return c.json({ error: "No data ingested" }, 400);
    }

    const filtered = filterStationary(frames);
    const allLaps = groupByLap(filtered);
    const complete = getCompleteLaps(allLaps);

    const summaries: LapSummary[] = [];
    for (const [num, lapFrames] of complete) {
        summaries.push(computeLapSummary(num, lapFrames, allLaps));
    }

    return c.json(summaries.sort((a, b) => a.lapNumber - b.lapNumber));
});

app.get("/analysis", (c) => {
    if (frames.length === 0) {
        return c.json({ error: "No data ingested" }, 400);
    }

    const filtered = filterStationary(frames);
    const allLaps = groupByLap(filtered);
    const complete = getCompleteLaps(allLaps);

    if (complete.size < 2) {
        return c.json({ error: "Need at least 2 complete laps for analysis" }, 400);
    }

    const summaries: LapSummary[] = [];
    for (const [num, lapFrames] of complete) {
        summaries.push(computeLapSummary(num, lapFrames, allLaps));
    }

    return c.json(buildAnalysis(summaries, complete));
});

// ============================================================
// SERVER
// ============================================================

const port = 3000;

export default {
    port,
    fetch: app.fetch,
};

console.log(`PitGPT API running on http://localhost:${port}`);
