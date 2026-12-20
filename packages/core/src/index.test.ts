import { describe, expect, it } from "vitest";
import {
  addStock,
  findDuplicateNeed,
  outstanding,
  parseItemType,
  parsePositiveInteger,
  presentNeed,
  sortNeeds,
  ValidationError,
} from "./index";

describe("phase 1 core math", () => {
  it("computes outstanding without going negative", () => {
    expect(outstanding(12, 0, 0)).toBe(12);
    expect(outstanding(12, 8, 10)).toBe(0);
  });

  it("adds stock only for positive whole numbers", () => {
    expect(addStock(20, 5)).toBe(25);
    expect(() => addStock(20, 0)).toThrow(ValidationError);
    expect(() => addStock(20, -2)).toThrow(ValidationError);
    expect(() => addStock(20, 1.5)).toThrow(ValidationError);
  });

  it("rejects invalid quantities and accepts any item name", () => {
    expect(parsePositiveInteger("3", "Quantity")).toBe(3);
    expect(() => parsePositiveInteger(0, "Quantity")).toThrow(/1 or more/);
    expect(parseItemType("food")).toBe("food");
    expect(parseItemType("  Medicines  ")).toBe("medicines");
    expect(() => parseItemType("   ")).toThrow(/Item name is required/);
    expect(() => parseItemType("x".repeat(61))).toThrow(/60 characters/);
    expect(parseItemType("jacket")).toBe("jacket");
  });

  it("keeps blanket and jacket needs distinct", () => {
    const needs = [
      { needId: "a-blanket", shelterId: "shelter-a", itemType: "blanket" as const },
      { needId: "b-jacket", shelterId: "shelter-b", itemType: "jacket" as const },
    ];
    expect(findDuplicateNeed(needs, "shelter-a", "blanket")).toBe(true);
    expect(findDuplicateNeed(needs, "shelter-a", "jacket")).toBe(false);
  });

  it("sorts urgent needs first", () => {
    const sorted = sortNeeds([
      { needId: "b", name: "Shelter B", urgent: false },
      { needId: "a", name: "Shelter A", urgent: true },
    ]);
    expect(sorted.map((need) => need.needId)).toEqual(["a", "b"]);
  });

  it("attaches outstanding to a need", () => {
    const need = presentNeed({
      needId: "need-shelter-a-blanket",
      shelterId: "shelter-a",
      name: "Shelter A",
      area: "South Delhi",
      itemType: "blanket",
      required: 12,
      received: 0,
      reserved: 0,
      urgent: true,
      lat: 28.5494,
      lng: 77.2501,
    });
    expect(need.outstanding).toBe(12);
  });
});
