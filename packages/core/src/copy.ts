import { formatItemQuantity } from "./items";
import { publicNeedPath } from "./appeals";
import type { NeedColor } from "./reconcile";

export type CopySource = "groq" | "template";

export const COPY_MAX_LENGTH = 500;

export interface AlertFacts {
  needId: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  outstanding: number;
  color: NeedColor;
  urgent: boolean;
  uncoveredHours: number;
  nearestPointName: string | null;
  nearestDistanceKm: number | null;
  nearestAvailable: number | null;
  gapQty: number;
  link: string;
}

export interface BriefFacts {
  kind: "suggestion" | "claim";
  pointName: string;
  shelterName: string;
  itemType: string;
  itemName: string;
  qty: number;
  qtyDeliver: number;
  qtyReturn: number;
  returnConfirmed: boolean;
  returnInstruction: string | null;
  distanceKm: number | null;
  distanceSource: string | null;
  checkpoint: string | null;
  checkpointLabel: string | null;
  reason: string | null;
}

export function alertTemplate(facts: AlertFacts): string {
  const quantity = formatItemQuantity(facts.itemType, facts.outstanding, facts.itemName);
  if (facts.outstanding <= 0) {
    return `${facts.shelterName} in ${facts.area}: the ${facts.itemName} need is covered. Share this update: ${facts.link}`;
  }
  const status = facts.urgent
    ? "This need is urgent."
    : facts.color === "red"
      ? `This need has been uncovered for ${facts.uncoveredHours} hours.`
      : "This need is still uncovered.";
  const drop = facts.nearestPointName
    ? `Drop donations at ${facts.nearestPointName} or share this request: ${facts.link}`
    : `Share this request: ${facts.link}`;
  const gap =
    facts.gapQty > 0
      ? ` Donated stock cannot cover ${formatItemQuantity(facts.itemType, facts.gapQty, facts.itemName)}.`
      : "";
  return `${facts.shelterName} in ${facts.area} needs ${quantity}. ${status}${gap} ${drop}`;
}

export function briefTemplate(facts: BriefFacts): string {
  const item = facts.itemName || facts.itemType;
  if (facts.kind === "suggestion") {
    const distance =
      facts.distanceKm === null
        ? ""
        : `, ${facts.distanceKm.toFixed(1)} km ${facts.distanceSource === "road" ? "by road" : "straight-line distance"} from ${facts.shelterName}`;
    const opening = facts.reason ? facts.reason.split(". Pick up ")[0].replace(/\.$/, "") : "";
    const prefix = opening ? `${opening}. ` : "";
    return `${prefix}Pick up ${formatItemQuantity(facts.itemType, facts.qty, item)} at ${facts.pointName} and deliver to ${facts.shelterName}${distance}.`;
  }

  const checkpoint = facts.checkpointLabel ? ` Current checkpoint: ${facts.checkpointLabel}.` : "";
  if (facts.returnInstruction) {
    const code =
      facts.qtyDeliver > 0 && facts.checkpoint !== "ReturnPending" && !["Received", "Returned"].includes(facts.checkpoint ?? "")
        ? " Enter the shelter’s drop code on arrival."
        : "";
    return `${facts.returnInstruction}.${code}${checkpoint}`;
  }
  if (facts.qtyReturn > 0 && facts.returnConfirmed) {
    return `${formatItemQuantity(facts.itemType, facts.qtyReturn, item)} was returned to ${facts.pointName}.${checkpoint}`;
  }
  if (facts.checkpoint === "Received") {
    return `${facts.shelterName} received ${formatItemQuantity(facts.itemType, facts.qtyDeliver, item)} from ${facts.pointName}.${checkpoint}`;
  }
  if (facts.checkpoint === "Cancelled" || facts.checkpoint === "Expired") {
    return `This run for ${formatItemQuantity(facts.itemType, facts.qty, item)} from ${facts.pointName} to ${facts.shelterName} is closed.${checkpoint}`;
  }
  const deliver = formatItemQuantity(facts.itemType, facts.qtyDeliver, item);
  if (facts.checkpoint === "Reserved") {
    return `Pick up ${deliver} at ${facts.pointName} and deliver it to ${facts.shelterName}. Enter the shelter’s drop code on arrival.${checkpoint}`;
  }
  return `Deliver ${deliver} from ${facts.pointName} to ${facts.shelterName}. Enter the shelter’s drop code on arrival.${checkpoint}`;
}

function numbersIn(text: string): number[] {
  const matches = text.match(/\d+(?:\.\d+)?/g) ?? [];
  return matches.map(Number);
}

export function allowedNumbers(facts: unknown): Set<number> {
  const allowed = new Set<number>();
  const visit = (value: unknown) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      allowed.add(value);
      allowed.add(Math.round(value * 10) / 10);
      return;
    }
    if (typeof value === "string") {
      for (const number of numbersIn(value)) allowed.add(number);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === "object") {
      Object.values(value).forEach(visit);
    }
  };
  visit(facts);
  return allowed;
}

/** Generated text is accepted only when it is short and every number in it appears in the facts. */
export function copyIsValid(text: string, facts: unknown): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.length > COPY_MAX_LENGTH) return false;
  const allowed = allowedNumbers(facts);
  return numbersIn(trimmed).every((number) => allowed.has(number));
}

export function alertFingerprint(facts: AlertFacts): string {
  return JSON.stringify([
    facts.shelterName,
    facts.area,
    facts.itemType,
    facts.itemName,
    facts.outstanding,
    facts.color,
    facts.urgent,
    facts.uncoveredHours,
    facts.nearestPointName,
    facts.nearestDistanceKm,
    facts.nearestAvailable,
    facts.gapQty,
    facts.link,
  ]);
}

export function briefFingerprint(facts: BriefFacts): string {
  return JSON.stringify(facts);
}

export { publicNeedPath };
