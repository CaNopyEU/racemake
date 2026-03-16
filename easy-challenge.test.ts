import { describe, test, expect } from "bun:test";
import { detectIssue, analyzeLap, analyzeStint, generateCoaching } from "./easy-challenge";

// ============================================================
// HELPERS — minimal sector/lap builders
// ============================================================

function makeDriverSector(overrides: Record<string, any> = {}) {
    return {
        time: 50,
        delta: +1.0,
        brakingPoints: [
            { turn: "T1", brakeMarker: 80, trailBraking: true, lockup: false, tcActive: false },
        ],
        tyreData: { avgSlip: 0.03, peakSlip: 0.07, avgTemp: { fl: 95, fr: 97, rl: 92, rr: 93 } },
        throttleTrace: { earlyLift: false, smoothApplication: true, fullThrottlePercent: 0.78 },
        ...overrides,
    };
}

function makeRefSector(overrides: Record<string, any> = {}) {
    return {
        time: 49,
        brakingPoints: [{ turn: "T1", brakeMarker: 85, trailBraking: true }],
        ...overrides,
    };
}

// ============================================================
// detectIssue
// ============================================================

describe("detectIssue", () => {
    test("detects early_lift when throttle lift is true", () => {
        const sector = makeDriverSector({
            throttleTrace: { earlyLift: true, smoothApplication: true, fullThrottlePercent: 0.65 },
        });
        const result = detectIssue(sector as any, makeRefSector() as any);
        expect(result.issue).toBe("early_lift");
    });

    test("detects traction_loss with TC + high slip + low throttle", () => {
        const sector = makeDriverSector({
            brakingPoints: [{ turn: "T1", brakeMarker: 80, trailBraking: true, lockup: false, tcActive: true }],
            tyreData: { avgSlip: 0.06, peakSlip: 0.15, avgTemp: { fl: 100, fr: 102, rl: 97, rr: 98 } },
            throttleTrace: { earlyLift: false, smoothApplication: false, fullThrottlePercent: 0.55 },
        });
        const result = detectIssue(sector as any, makeRefSector() as any);
        expect(result.issue).toBe("traction_loss");
    });

    test("detects late_braking when brake marker is significantly lower than reference", () => {
        const sector = makeDriverSector({
            brakingPoints: [{ turn: "T1", brakeMarker: 70, trailBraking: true, lockup: false, tcActive: false }],
        });
        const ref = makeRefSector({
            brakingPoints: [{ turn: "T1", brakeMarker: 85, trailBraking: true }],
        });
        const result = detectIssue(sector as any, ref as any);
        expect(result.issue).toBe("late_braking");
    });

    test("detects overcorrection with high avg slip and no TC", () => {
        const sector = makeDriverSector({
            tyreData: { avgSlip: 0.06, peakSlip: 0.08, avgTemp: { fl: 95, fr: 97, rl: 92, rr: 93 } },
        });
        const result = detectIssue(sector as any, makeRefSector() as any);
        expect(result.issue).toBe("overcorrection");
    });

    test("early_lift takes priority over traction_loss", () => {
        const sector = makeDriverSector({
            brakingPoints: [{ turn: "T1", brakeMarker: 80, trailBraking: true, lockup: false, tcActive: true }],
            tyreData: { avgSlip: 0.06, peakSlip: 0.15, avgTemp: { fl: 100, fr: 102, rl: 97, rr: 98 } },
            throttleTrace: { earlyLift: true, smoothApplication: false, fullThrottlePercent: 0.55 },
        });
        const result = detectIssue(sector as any, makeRefSector() as any);
        expect(result.issue).toBe("early_lift");
    });
});

// ============================================================
// analyzeLap
// ============================================================

describe("analyzeLap", () => {
    const ref = {
        track: "Test", car: "Test", totalTime: 100,
        sectors: {
            s1: makeRefSector(),
            s2: makeRefSector(),
        },
    };

    test("sorts findings by delta descending (worst first)", () => {
        const driver = {
            track: "Test", car: "Test", totalTime: 105,
            sectors: {
                s1: makeDriverSector({ delta: 0.5 }),
                s2: makeDriverSector({ delta: 2.0 }),
            },
        };
        const result = analyzeLap(ref as any, driver as any);
        expect(result.findings[0].delta).toBe(2.0);
        expect(result.findings[1].delta).toBe(0.5);
    });

    test("calculates totalDelta correctly", () => {
        const driver = {
            track: "Test", car: "Test", totalTime: 105,
            sectors: {
                s1: makeDriverSector({ delta: 0.3 }),
                s2: makeDriverSector({ delta: 1.2 }),
            },
        };
        const result = analyzeLap(ref as any, driver as any);
        expect(result.totalDelta).toBeCloseTo(1.5, 5);
    });

    test("skips sectors missing from reference", () => {
        const driver = {
            track: "Test", car: "Test", totalTime: 105,
            sectors: {
                s1: makeDriverSector({ delta: 0.5 }),
                s3: makeDriverSector({ delta: 1.0 }),
            },
        };
        const result = analyzeLap(ref as any, driver as any);
        expect(result.findings.length).toBe(1);
        expect(result.findings[0].sectorKey).toBe("s1");
    });
});

// ============================================================
// analyzeStint
// ============================================================

describe("analyzeStint", () => {
    const ref = {
        track: "Test", car: "Test", totalTime: 100,
        sectors: { s1: makeRefSector(), s2: makeRefSector() },
    };

    test("returns empty trends for single lap", () => {
        const lap = {
            track: "Test", car: "Test", totalTime: 102,
            sectors: { s1: makeDriverSector({ delta: 0.5 }), s2: makeDriverSector({ delta: 1.0 }) },
        };
        const result = analyzeStint(ref as any, [lap as any]);
        expect(result.laps.length).toBe(1);
        expect(result.trends.length).toBe(0);
    });

    test("returns empty for no laps", () => {
        const result = analyzeStint(ref as any, []);
        expect(result.laps.length).toBe(0);
        expect(result.trends.length).toBe(0);
    });

    test("detects worsening trend when same issue with growing delta", () => {
        const lap1 = {
            track: "Test", car: "Test", totalTime: 102,
            sectors: {
                s1: makeDriverSector({ delta: 0.5 }),
                s2: makeDriverSector({
                    delta: 1.0,
                    brakingPoints: [{ turn: "T1", brakeMarker: 80, trailBraking: true, lockup: false, tcActive: true }],
                    tyreData: { avgSlip: 0.06, peakSlip: 0.15, avgTemp: { fl: 100, fr: 102, rl: 97, rr: 98 } },
                    throttleTrace: { earlyLift: false, smoothApplication: false, fullThrottlePercent: 0.55 },
                }),
            },
        };
        const lap2 = {
            track: "Test", car: "Test", totalTime: 104,
            sectors: {
                s1: makeDriverSector({ delta: 0.8 }),
                s2: makeDriverSector({
                    delta: 2.5,
                    brakingPoints: [{ turn: "T1", brakeMarker: 80, trailBraking: true, lockup: false, tcActive: true }],
                    tyreData: { avgSlip: 0.08, peakSlip: 0.18, avgTemp: { fl: 108, fr: 110, rl: 105, rr: 107 } },
                    throttleTrace: { earlyLift: false, smoothApplication: false, fullThrottlePercent: 0.45 },
                }),
            },
        };
        const result = analyzeStint(ref as any, [lap1 as any, lap2 as any]);
        const s2trend = result.trends.find((t) => t.sectorKey === "s2");
        expect(s2trend?.trend).toContain("worsening");
    });
});

// ============================================================
// generateCoaching
// ============================================================

describe("generateCoaching", () => {
    test("returns worst sector as problem sector", () => {
        const analysis = {
            findings: [
                { sector: 2, sectorKey: "s2", delta: 1.5, issue: "traction_loss" as const, details: "test" },
                { sector: 1, sectorKey: "s1", delta: 0.3, issue: "late_braking" as const, details: "test" },
            ],
            totalDelta: 1.8,
        };
        const config = { coachVoice: "pitgpt" as const, units: "metric" as const };
        const result = generateCoaching(analysis, config);
        expect(result.problemSector).toBe(2);
        expect(result.issue).toBe("traction_loss");
        expect(result.timeLost).toBe(1.5);
    });

    test("returns clean lap message when no findings", () => {
        const analysis = { findings: [], totalDelta: 0 };
        const config = { coachVoice: "pitgpt" as const, units: "metric" as const };
        const result = generateCoaching(analysis, config);
        expect(result.problemSector).toBe(0);
        expect(result.coachingMessage).toContain("Clean lap");
    });
});
