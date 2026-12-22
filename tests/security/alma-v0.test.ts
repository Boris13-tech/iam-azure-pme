import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALMA_RULES, recommend } from "../../lib/alma/recommend";
import { SECTION_ORDER, WIDGETS, WIDGET_IDS, type PostureResponse, type SectionId, type Widget } from "../../lib/dashboard/posture-contract";

const asOf = "2026-12-22T08:00:00.000Z";
function posture(widgets: Widget[]): PostureResponse {
  const sections = Object.fromEntries(SECTION_ORDER.map(s => [s, widgets.filter(w => WIDGETS[w.id].section === s)])) as Record<SectionId, Widget[]>;
  const attention = widgets.flatMap(w => w.state === "ok" && typeof w.value === "number" && w.value > 0 && "attention" in WIDGETS[w.id]
    ? [{ id: w.id, count: w.value, section: WIDGETS[w.id].section as SectionId }] : []);
  return { contractVersion: 1, asOf, organization: { id: "o", name: "Org" }, tenant: { id: "t", name: "T" },
    viewer: { onboardingChecklist: false }, sections, attention };
}

describe("ALMA v0: observe, reason, recommend, never act", () => {
  it("has exactly one rule per attention widget", () => {
    expect(Object.keys(ALMA_RULES).sort()).toEqual(WIDGET_IDS.filter(id => "attention" in WIDGETS[id]).sort());
  });

  it("recommends only what the posture flags, highest priority then largest count first, each with its evidence", () => {
    const report = recommend(posture([
      { id: "access.expiringWithin7d", state: "ok", value: 9 },
      { id: "auth.lockedLocalIdentities", state: "ok", value: 2 },
      { id: "access.nonActiveSubjectsWithEffectiveAccess", state: "ok", value: 1 },
      { id: "auth.compromisedLocalAuthenticators", state: "ok", value: 3 },
      { id: "access.activeRowsPastValidity", state: "ok", value: 0 },
      { id: "sessions.active", state: "ok", value: 40 },
    ]));
    expect(report.mode).toBe("observe_only");
    expect(report.recommendations.map(r => r.id)).toEqual(["auth.compromisedLocalAuthenticators",
      "access.nonActiveSubjectsWithEffectiveAccess", "auth.lockedLocalIdentities", "access.expiringWithin7d"]);
    expect(report.recommendations[0].evidence).toEqual({ widgetId: "auth.compromisedLocalAuthenticators", count: 3, asOf });
  });

  it("names what it could not observe, and never mentions a restricted widget", () => {
    const report = recommend(posture([
      { id: "auth.entraSignInEvidence", state: "unavailable", reason: "QUERY_FAILED" },
      { id: "governance.sodExistingViolations", state: "not_implemented", reason: "SOD_ENGINE_IS_PREVENTIVE_ONLY" },
      { id: "auth.compromisedLocalAuthenticators", state: "restricted" },
    ]));
    expect(report.recommendations).toEqual([]);
    expect(report.blindSpots).toEqual([{ widgetId: "auth.entraSignInEvidence", reason: "QUERY_FAILED" },
      { widgetId: "governance.sodExistingViolations", reason: "SOD_ENGINE_IS_PREVENTIVE_ONLY" }]);
    expect(JSON.stringify(report)).not.toContain("compromised");
  });

  it("never trusts the attention list: ids, counts and sections come from the widgets the viewer sees", () => {
    const report = recommend({ ...posture([
      { id: "auth.lockedLocalIdentities", state: "ok", value: 2 },
      { id: "auth.lockedLocalIdentities", state: "ok", value: 7 },
      { id: "access.activeRowsPastValidity", state: "ok", value: 0 },
      { id: "auth.compromisedLocalAuthenticators", state: "restricted" },
      { id: "sessions.active", state: "ok", value: 40 },
    ]), attention: [
      { id: "auth.lockedLocalIdentities", count: 99, section: "identity" },
      { id: "access.activeRowsPastValidity", count: 5, section: "access" },
      { id: "auth.compromisedLocalAuthenticators", count: 5, section: "sessions" },
    ] });
    expect(report.recommendations).toEqual([{ id: "auth.lockedLocalIdentities", priority: 2, section: "sessions",
      action: ALMA_RULES["auth.lockedLocalIdentities"].action, evidence: { widgetId: "auth.lockedLocalIdentities", count: 2, asOf } }]);
    expect(JSON.stringify(report)).not.toContain("compromised");
  });

  it("ignores unknown ids and inherited keys without crashing, and keeps the first entry per widget", () => {
    const sections = { ...posture([]).sections, access: [
      { id: "unknown.widgetFromANewerServer", state: "ok", value: 1 },
      { id: "unknown.other", state: "unavailable", reason: "QUERY_FAILED" },
      { id: "toString", state: "ok", value: 1 },
      { id: "constructor", state: "not_implemented", reason: "X" },
      { id: "auth.compromisedLocalAuthenticators", state: "restricted" },
      { id: "auth.compromisedLocalAuthenticators", state: "ok", value: 4 },
      { id: "auth.entraSignInEvidence", state: "unavailable", reason: "QUERY_FAILED" },
      { id: "auth.entraSignInEvidence", state: "unavailable", reason: "QUERY_FAILED" },
    ] } as unknown as PostureResponse["sections"];
    const report = recommend({ ...posture([]), sections });
    expect(report.recommendations).toEqual([]);
    expect(report.blindSpots).toEqual([{ widgetId: "auth.entraSignInEvidence", reason: "QUERY_FAILED" }]);
  });

  it("reads no database and imports no writer: only the posture contract", () => {
    const source = readFileSync("lib/alma/recommend.ts", "utf8");
    // Every literal module reference (static, side-effect, dynamic import, require); a regression guard, not a sandbox.
    const modules = [...source.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]([^"'`]+)["'`]/g)].map(m => m[1]);
    expect(modules).toEqual(["../dashboard/posture-contract"]);
    expect(source).not.toMatch(/\bimport\s*\(|\brequire\b|\bfetch\b|prisma|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bRequest\b|localStorage|sessionStorage|indexedDB|\bdocument\.|\bwindow\.|\bprocess\.|\bnavigator\./i);
  });
});
