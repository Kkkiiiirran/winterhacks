import { describe, expect, it } from "vitest";
import {
  SEED_NEEDS,
  SEED_POINTS,
  appealAmount,
  buildAppeal,
  buildSuggestions,
  defaultUnitPrice,
  formatRupees,
  gapQuantity,
  parseUnitPrice,
  publicNeedPath,
  unitPriceFor,
} from "./index";

describe("rupee appeals", () => {
  it("uses default unit prices and a default for other items", () => {
    expect(defaultUnitPrice("blanket")).toBe(400);
    expect(defaultUnitPrice("Jacket")).toBe(700);
    expect(defaultUnitPrice("rice")).toBe(60);
    expect(defaultUnitPrice("soap bars")).toBe(30);
    expect(defaultUnitPrice("medicines")).toBe(50);
    expect(defaultUnitPrice("books")).toBe(100);
  });

  it("uses an edited unit price", () => {
    expect(unitPriceFor("blanket", { blanket: 450 })).toBe(450);
    expect(unitPriceFor("blanket", {})).toBe(400);
  });

  it("rejects prices that are not whole rupees of 1 or more", () => {
    expect(() => parseUnitPrice(0)).toThrow("Unit price must be a whole number of rupees of 1 or more.");
    expect(() => parseUnitPrice(12.5)).toThrow("Unit price must be a whole number of rupees of 1 or more.");
    expect(() => parseUnitPrice("abc")).toThrow("Unit price must be a whole number of rupees of 1 or more.");
    expect(parseUnitPrice("450")).toBe(450);
    expect(parseUnitPrice(30)).toBe(30);
  });

  it("calculates the gap from matching and the rupee amount", () => {
    const needs = SEED_NEEDS.map((need) =>
      need.needId === "need-shelter-a-blanket" ? { ...need, required: 40, outstanding: 40 } : need,
    );
    const matching = buildSuggestions(SEED_POINTS, needs, []);
    expect(gapQuantity("need-shelter-a-blanket", matching.uncovered)).toBe(12);
    expect(appealAmount(12, 400)).toBe(4800);
    expect(formatRupees(4800)).toBe("₹4,800");
    const appeal = buildAppeal({
      needId: "need-shelter-a-blanket",
      shelterName: "Shelter A",
      area: "South Delhi",
      itemType: "blanket",
      itemName: "blanket",
      gapQty: 12,
      unitPrice: 400,
    });
    expect(appeal.amountInr).toBe(4800);
    expect(appeal.covered).toBe(false);
    expect(appeal.publicPath).toBe("/appeals/need-shelter-a-blanket");
  });

  it("reports a covered gap when matching covers the need", () => {
    const matching = buildSuggestions(SEED_POINTS, SEED_NEEDS, []);
    expect(gapQuantity("need-shelter-a-blanket", matching.uncovered)).toBe(0);
    const appeal = buildAppeal({
      needId: "need-shelter-a-blanket",
      shelterName: "Shelter A",
      area: "South Delhi",
      itemType: "blanket",
      itemName: "blanket",
      gapQty: 0,
      unitPrice: 400,
    });
    expect(appeal.covered).toBe(true);
    expect(appeal.summary).toContain("is covered");
  });

  it("encodes spaces in public need paths", () => {
    expect(publicNeedPath("need-shelter-b-soap bars")).toBe("/needs/need-shelter-b-soap%20bars");
  });
});
