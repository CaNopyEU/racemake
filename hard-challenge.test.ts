import { describe, test, expect } from "bun:test";
import {
    isStationary,
    filterStationary,
    isOutLap,
    isIncompleteLap,
    getCompleteLaps,
    detectIssue,
} from "./hard-challenge";
import type { TelemetryFrame } from "./hard-chellange";

// ============================================================
// HELPERS
// ============================================================

function makeFrame(overrides: Partial<TelemetryFrame> = {}): TelemetryFrame {
    return {
        ts: 100,
        lap: 1,
        pos: 0.5,
        spd: 200,
        thr: 0.8,
        brk: 0.0,
        str: 0.0,
        gear: 5,
        rpm: 8000,
        tyres: { fl: 95, fr: 97, rl: 92, rr: 93 },
        ...overrides,
    };
}

// ============================================================
// isStationary
// ============================================================

describe("isStationary", () => {
    test("moving car is not stationary", () => {
        expect(isStationary(makeFrame({ spd: 120 }), null)).toBe(false);
    });

    test("slow car with same position is stationary", () => {
        const prev = makeFrame({ spd: 2, pos: 0.5 });
        const curr = makeFrame({ spd: 3, pos: 0.5 });
        expect(isStationary(curr, prev)).toBe(true);
    });

    test("slow car with changing position is not stationary", () => {
        const prev = makeFrame({ spd: 3, pos: 0.500 });
        const curr = makeFrame({ spd: 3, pos: 0.510 });
        expect(isStationary(curr, prev)).toBe(false);
    });

    test("zero speed with no previous frame is stationary", () => {
        expect(isStationary(makeFrame({ spd: 0 }), null)).toBe(true);
    });
});

// ============================================================
// filterStationary
// ============================================================

describe("filterStationary", () => {
    test("removes stationary frames", () => {
        const frames = [
            makeFrame({ ts: 1, spd: 200, pos: 0.1 }),
            makeFrame({ ts: 2, spd: 0, pos: 0.1 }),
            makeFrame({ ts: 3, spd: 0, pos: 0.1 }),
            makeFrame({ ts: 4, spd: 180, pos: 0.3 }),
        ];
        const result = filterStationary(frames);
        expect(result.length).toBe(2);
        expect(result[0].ts).toBe(1);
        expect(result[1].ts).toBe(4);
    });

    test("keeps all frames if none are stationary", () => {
        const frames = [
            makeFrame({ ts: 1, spd: 100 }),
            makeFrame({ ts: 2, spd: 150 }),
        ];
        expect(filterStationary(frames).length).toBe(2);
    });
});

// ============================================================
// isOutLap / isIncompleteLap
// ============================================================

describe("isOutLap", () => {
    test("detects out-lap starting mid-track", () => {
        const frames = [makeFrame({ pos: 0.541 }), makeFrame({ pos: 0.6 })];
        expect(isOutLap(frames)).toBe(true);
    });

    test("normal lap starting near 0 is not out-lap", () => {
        const frames = [makeFrame({ pos: 0.003 }), makeFrame({ pos: 0.1 })];
        expect(isOutLap(frames)).toBe(false);
    });
});

describe("isIncompleteLap", () => {
    test("detects incomplete lap ending early", () => {
        const frames = [makeFrame({ pos: 0.003 }), makeFrame({ pos: 0.125 })];
        expect(isIncompleteLap(frames)).toBe(true);
    });

    test("complete lap ending near 1.0 is not incomplete", () => {
        const frames = [makeFrame({ pos: 0.003 }), makeFrame({ pos: 0.993 })];
        expect(isIncompleteLap(frames)).toBe(false);
    });
});

// ============================================================
// getCompleteLaps
// ============================================================

describe("getCompleteLaps", () => {
    test("excludes out-lap and incomplete lap", () => {
        const laps = new Map<number, TelemetryFrame[]>();
        laps.set(0, [makeFrame({ pos: 0.541 }), makeFrame({ pos: 0.99 })]);      // out-lap
        laps.set(1, [makeFrame({ pos: 0.003 }), makeFrame({ pos: 0.993 })]);     // complete
        laps.set(2, [makeFrame({ pos: 0.004 }), makeFrame({ pos: 0.996 })]);     // complete
        laps.set(3, [makeFrame({ pos: 0.003 }), makeFrame({ pos: 0.125 })]);     // incomplete

        const complete = getCompleteLaps(laps);
        expect(complete.size).toBe(2);
        expect(complete.has(1)).toBe(true);
        expect(complete.has(2)).toBe(true);
    });
});

// ============================================================
// detectIssue
// ============================================================

describe("detectIssue", () => {
    test("detects tyre_overheat when any tyre > 110", () => {
        const frames = [
            makeFrame({ tyres: { fl: 105, fr: 107, rl: 102, rr: 104 } }),
            makeFrame({ tyres: { fl: 112, fr: 115, rl: 109, rr: 111 } }),
            makeFrame({ tyres: { fl: 108, fr: 110, rl: 105, rr: 107 } }),
        ];
        const result = detectIssue(frames);
        expect(result.issue).toBe("tyre_overheat");
        expect(result.details).toContain("115"); // peak, not first > 110
    });

    test("detects heavy_braking when brake > 0.8 and speed > 200", () => {
        const frames = [
            makeFrame({ brk: 0.9, spd: 220 }),
            makeFrame({ brk: 0.3, spd: 150 }),
        ];
        const result = detectIssue(frames);
        expect(result.issue).toBe("heavy_braking");
    });

    test("does not flag heavy_braking at low speed", () => {
        const frames = [
            makeFrame({ brk: 0.9, spd: 80, thr: 0.7 }),
            makeFrame({ brk: 0.0, spd: 150, thr: 0.8 }),
        ];
        const result = detectIssue(frames);
        expect(result.issue).not.toBe("heavy_braking");
    });

    test("detects low_throttle when avg throttle < 0.6", () => {
        const frames = [
            makeFrame({ thr: 0.3, tyres: { fl: 90, fr: 92, rl: 88, rr: 89 } }),
            makeFrame({ thr: 0.4, tyres: { fl: 90, fr: 92, rl: 88, rr: 89 } }),
            makeFrame({ thr: 0.5, tyres: { fl: 90, fr: 92, rl: 88, rr: 89 } }),
        ];
        const result = detectIssue(frames);
        expect(result.issue).toBe("low_throttle");
    });

    test("tyre_overheat takes priority over heavy_braking", () => {
        const frames = [
            makeFrame({ brk: 0.9, spd: 220, tyres: { fl: 115, fr: 118, rl: 112, rr: 114 } }),
        ];
        const result = detectIssue(frames);
        expect(result.issue).toBe("tyre_overheat");
    });
});
