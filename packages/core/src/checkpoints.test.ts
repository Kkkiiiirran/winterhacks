import { describe, expect, it } from "vitest";
import {
  ConflictError,
  ValidationError,
  buildSuggestions,
  codeMatches,
  displayItemName,
  formatItemQuantity,
  inventoryFromPoint,
  isCodeLocked,
  needIdFor,
  nextCheckpoint,
  normalizeItemName,
  parseDropCode,
  parseItemType,
  presentNeed,
  type Checkpoint,
  type CollectionPoint,
} from "./index";

describe("general item names", () => {
  it("trims names, collapses spaces, and ignores letter case", () => {
    expect(normalizeItemName("  Rice  ")).toBe("rice");
    expect(normalizeItemName("Soap   bars")).toBe("soap bars");
    expect(parseItemType("RICE")).toBe(parseItemType("rice"));
    expect(displayItemName("  Winter   Sweaters ")).toBe("Winter Sweaters");
  });

  it("requires a name of 1 to 60 characters", () => {
    expect(() => parseItemType("")).toThrow(ValidationError);
    expect(() => parseItemType(12)).toThrow("Item name is required.");
    expect(parseItemType("a".repeat(60))).toHaveLength(60);
    expect(() => parseItemType("a".repeat(61))).toThrow("Item name must be 60 characters or fewer.");
  });

  it("shows rice in kilograms and keeps item ids stable", () => {
    expect(formatItemQuantity("rice", 10)).toBe("10 kg of rice");
    expect(formatItemQuantity("medicines", 3, "Medicines")).toBe("3 medicines");
    expect(formatItemQuantity("soap bars", 6)).toBe("6 soap bars");
    expect(needIdFor("shelter-b", "Soap Bars")).toBe("need-shelter-b-soap%20bars");
    expect(needIdFor("shelter-a", "blanket")).toBe("need-shelter-a-blanket");
  });

  it("reads legacy blanket and jacket stock as inventory", () => {
    const inventory = inventoryFromPoint({
      blanketAvailable: 20,
      blanketReserved: 12,
      jacketAvailable: 6,
      jacketReserved: 0,
    });
    expect(inventory.blanket).toEqual({ itemName: "blanket", available: 20, reserved: 12, inTransit: 0 });
    expect(inventory.jacket).toEqual({ itemName: "jacket", available: 6, reserved: 0, inTransit: 0 });
  });

  it("matches only the same donated item", () => {
    const point = {
      pointId: "p1",
      name: "Point",
      area: "Point",
      inventory: {
        rice: { itemName: "Rice", available: 10, reserved: 0, inTransit: 0 },
        medicines: { itemName: "Medicines", available: 4, reserved: 0, inTransit: 0 },
      },
      lat: 28.6,
      lng: 77.2,
      checkpoint: "LoggedAtPoint",
      checkpointLabel: "At collection point",
    } as CollectionPoint;
    const soapNeed = presentNeed({
      needId: "soap",
      shelterId: "s1",
      name: "Shelter",
      area: "Area",
      itemType: "soap bars",
      itemName: "soap bars",
      required: 3,
      received: 0,
      reserved: 0,
      urgent: false,
      lat: 28.55,
      lng: 77.25,
    });
    const medicineNeed = presentNeed({ ...soapNeed, needId: "med", itemType: "medicines", itemName: "Medicines", required: 4 });

    const result = buildSuggestions([point], [soapNeed, medicineNeed], []);
    expect(result.suggestions.map((item) => [item.needId, item.itemType, item.pointId, item.qty])).toEqual([
      ["med", "medicines", "p1", 4],
    ]);
    expect(result.suggestions[0].itemName).toBe("Medicines");
    expect(result.uncovered).toMatchObject([{ needId: "soap", unmetQty: 3 }]);
  });
});

describe("checkpoint chain", () => {
  it("allows pickup, trip, arrival, and delivery in order", () => {
    expect(nextCheckpoint("Reserved", "pickup")).toBe("PickedUp");
    expect(nextCheckpoint("PickedUp", "transit")).toBe("InTransit");
    expect(nextCheckpoint("InTransit", "arrive")).toBe("Arrived");
    expect(nextCheckpoint("Arrived", "deliver")).toBe("Received");
  });

  it("rejects skipped and repeated transitions and names the current checkpoint", () => {
    const cases: Array<[Checkpoint, "pickup" | "transit" | "arrive" | "deliver"]> = [
      ["Reserved", "arrive"],
      ["Reserved", "deliver"],
      ["Reserved", "transit"],
      ["PickedUp", "pickup"],
      ["PickedUp", "arrive"],
      ["InTransit", "transit"],
      ["InTransit", "deliver"],
      ["Arrived", "arrive"],
      ["Received", "deliver"],
      ["Received", "pickup"],
    ];
    for (const [current, action] of cases) {
      expect(() => nextCheckpoint(current, action)).toThrow(ConflictError);
    }
    expect(() => nextCheckpoint("Reserved", "arrive")).toThrow(
      "Cannot mark arrival while this run is reserved for pickup.",
    );
    expect(() => nextCheckpoint("PickedUp", "deliver")).toThrow(
      "Cannot confirm delivery while this run is picked up.",
    );
    expect(() => nextCheckpoint("Received", "deliver")).toThrow(
      "Cannot confirm delivery while this run is received by shelter.",
    );
  });

  it("accepts only a 6-digit drop code", () => {
    expect(parseDropCode("012345")).toBe("012345");
    expect(parseDropCode(" 123456 ")).toBe("123456");
    for (const value of ["12345", "1234567", "12a456", "", undefined, null]) {
      expect(() => parseDropCode(value)).toThrow("Drop code must be exactly 6 digits.");
    }
  });

  it("matches equal code hashes and locks after 5 wrong attempts", () => {
    expect(codeMatches("abc123", "abc123")).toBe(true);
    expect(codeMatches("abc123", "abc124")).toBe(false);
    expect(codeMatches("abc", "abcd")).toBe(false);
    expect(codeMatches("", "")).toBe(false);
    expect(isCodeLocked(4)).toBe(false);
    expect(isCodeLocked(5)).toBe(true);
    expect(isCodeLocked(6)).toBe(true);
  });
});
