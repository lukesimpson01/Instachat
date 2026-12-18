import { describe, expect, it } from "vitest";
import { calculateGenerationProgress, rankMemory, boundedText } from "../server/logic";

describe("generation progress", () => {
  it("uses weighted persisted task progress", () => {
    const tasks = [
      { id: "a", label: "A", weight: 25, status: "completed" as const, progress: 100 },
      { id: "b", label: "B", weight: 75, status: "running" as const, progress: 40 }
    ];
    expect(calculateGenerationProgress(tasks)).toBe(55);
  });
  it("does not exceed 100 percent", () => {
    expect(calculateGenerationProgress([{ id: "a", label: "A", weight: 1, status: "completed" as const, progress: 100 }])).toBe(100);
  });
  it("returns zero for empty work", () => { expect(calculateGenerationProgress([])).toBe(0); });
});
describe("memory scoring", () => {
  it("weights semantic relevance most heavily", () => {
    expect(rankMemory({ semanticSimilarity: 1, recency: 0, importance: 0, emotionalWeight: 0, relationshipRelevance: 0, conversationRelevance: 0 })).toBe(0.4);
  });
});
describe("bounded text", () => {
  it("trims and caps input", () => {
    expect(boundedText("  hello  ", 4)).toBe("hell");
    expect(boundedText(12)).toBe("");
  });
});
