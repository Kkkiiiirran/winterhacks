import { describe, expect, it } from "vitest";
import {
  alertTemplate,
  briefTemplate,
  copyIsValid,
  type AlertFacts,
  type BriefFacts,
} from "./index";

const alert: AlertFacts = {
  needId: "need-shelter-a-blanket",
  shelterName: "Shelter A",
  area: "South Delhi",
  itemType: "blanket",
  itemName: "blanket",
  outstanding: 12,
  color: "red",
  urgent: true,
  uncoveredHours: 1,
  nearestPointName: "Lajpat Nagar",
  nearestDistanceKm: 4.3,
  nearestAvailable: 20,
  gapQty: 0,
  link: "https://main.d2djn7fofpnemq.amplifyapp.com/needs/need-shelter-a-blanket",
};

const brief: BriefFacts = {
  kind: "claim",
  pointName: "Lajpat Nagar",
  shelterName: "Shelter A",
  itemType: "rice",
  itemName: "rice",
  qty: 10,
  qtyDeliver: 6,
  qtyReturn: 4,
  returnConfirmed: false,
  returnInstruction: "Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar",
  distanceKm: 4.3,
  distanceSource: "road",
  checkpoint: "InTransit",
  checkpointLabel: "In transit",
  reason: null,
};

describe("copy templates and validation", () => {
  it("writes an alert template from the need facts", () => {
    const text = alertTemplate(alert);
    expect(text).toContain("Shelter A in South Delhi needs 12 blankets.");
    expect(text).toContain("This need is urgent.");
    expect(text).toContain("Drop donations at Lajpat Nagar");
    expect(text).toContain(alert.link);
  });

  it("mentions how long an aged red need has been uncovered", () => {
    const text = alertTemplate({ ...alert, urgent: false, uncoveredHours: 7 });
    expect(text).toContain("This need has been uncovered for 7 hours.");
  });

  it("writes a run brief with the deliver and return instruction", () => {
    const text = briefTemplate(brief);
    expect(text).toContain("Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar.");
    expect(text).toContain("Enter the shelter’s drop code on arrival.");
    expect(text).toContain("Current checkpoint: In transit.");
  });

  it("writes a suggestion brief with quantity and distance", () => {
    const text = briefTemplate({
      ...brief,
      kind: "suggestion",
      itemType: "blanket",
      itemName: "blanket",
      qty: 12,
      qtyDeliver: 12,
      qtyReturn: 0,
      returnInstruction: null,
      checkpoint: null,
      checkpointLabel: null,
      reason: "Urgent blanket need at Shelter A.",
    });
    expect(text).toContain("Pick up 12 blankets at Lajpat Nagar and deliver to Shelter A, 4.3 km by road");
    expect(text.match(/Pick up 12 blankets/g)).toHaveLength(1);
  });

  it("accepts generated text whose numbers come from the facts", () => {
    expect(copyIsValid("Shelter A needs 12 blankets, 4.3 km from Lajpat Nagar.", alert)).toBe(true);
    expect(copyIsValid("Deliver 6 kg of rice and return 4 kg of rice to Lajpat Nagar.", brief)).toBe(true);
  });

  it("rejects generated text containing numbers absent from the facts", () => {
    expect(copyIsValid("Shelter A needs 99 blankets.", alert)).toBe(false);
    expect(copyIsValid("Deliver 8 kg of rice.", brief)).toBe(false);
  });

  it("rejects empty or overly long generated text", () => {
    expect(copyIsValid("   ", alert)).toBe(false);
    expect(copyIsValid("blankets ".repeat(80), alert)).toBe(false);
  });
});
