import { ValidationError } from "./errors";
import { formatItemQuantity, normalizeItemName } from "./items";
import type { UncoveredNeed } from "./matching";

export const DEFAULT_UNIT_PRICES: Record<string, number> = {
  blanket: 400,
  jacket: 700,
  rice: 60,
  "soap bars": 30,
  medicines: 50,
};

export const DEFAULT_OTHER_UNIT_PRICE = 100;

export interface UnitPrice {
  itemType: string;
  itemName: string;
  unitPrice: number;
  source: "default" | "edited";
}

export function defaultUnitPrice(itemType: string): number {
  return DEFAULT_UNIT_PRICES[normalizeItemName(itemType)] ?? DEFAULT_OTHER_UNIT_PRICE;
}

export function unitPriceFor(itemType: string, prices: Record<string, number> = {}): number {
  const key = normalizeItemName(itemType);
  const edited = prices[key];
  if (typeof edited === "number" && Number.isInteger(edited) && edited >= 1) return edited;
  return defaultUnitPrice(key);
}

export function parseUnitPrice(value: unknown): number {
  if (typeof value === "string" && value.trim() !== "" && /^\d+$/.test(value.trim())) {
    value = Number(value.trim());
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError("Unit price must be a whole number of rupees of 1 or more.");
  }
  if (value > 1000000) {
    throw new ValidationError("Unit price is too large.");
  }
  return value;
}

/** Quantity of this need still uncovered after priority-aware matching. */
export function gapQuantity(needId: string, uncovered: UncoveredNeed[]): number {
  const entry = uncovered.find((item) => item.needId === needId);
  return entry ? Math.max(0, Number(entry.unmetQty)) : 0;
}

export function appealAmount(gapQty: number, unitPrice: number): number {
  return Math.max(0, gapQty) * unitPrice;
}

export function formatRupees(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export interface AppealView {
  needId: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  gapQty: number;
  unitPrice: number;
  amountInr: number;
  covered: boolean;
  publicPath: string;
  summary: string;
}

export function buildAppeal(input: {
  needId: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  gapQty: number;
  unitPrice: number;
}): AppealView {
  const gapQty = Math.max(0, input.gapQty);
  const amountInr = appealAmount(gapQty, input.unitPrice);
  const quantity = formatItemQuantity(input.itemType, gapQty, input.itemName);
  return {
    needId: input.needId,
    shelterName: input.shelterName,
    area: input.area,
    itemType: input.itemType,
    itemName: input.itemName,
    gapQty,
    unitPrice: input.unitPrice,
    amountInr,
    covered: gapQty === 0,
    publicPath: `/appeals/${encodeURIComponent(input.needId)}`,
    summary:
      gapQty === 0
        ? `The ${input.itemName} gap at ${input.shelterName} is covered.`
        : `${input.shelterName} in ${input.area} still needs ${quantity} that donated stock cannot cover. At ${formatRupees(input.unitPrice)} each, the gap is ${formatRupees(amountInr)}.`,
  };
}

export function publicNeedPath(needId: string): string {
  return `/needs/${encodeURIComponent(needId)}`;
}
