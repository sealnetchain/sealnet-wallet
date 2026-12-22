import { isValidSealNetAddress } from "./sealnet-network";

export interface SavedAddressEntry {
  id: string;
  label: string;
  address: string;
  createdAt: string;
  updatedAt: string;
}

export const SAVED_ADDRESSES_STORAGE_KEY = "sealnet_saved_addresses_v1";
const MAX_SAVED_ADDRESS_LABEL_LENGTH = 48;

function getSafeStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

export function readSavedAddresses(): SavedAddressEntry[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_ADDRESSES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenAddresses = new Set<string>();
    const entries: SavedAddressEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<SavedAddressEntry>;
      const addr = typeof obj.address === "string" ? obj.address.trim() : "";
      const label = typeof obj.label === "string" ? obj.label.trim() : "";
      if (!addr || !label || !isValidSealNetAddress(addr) || seenAddresses.has(addr)) {
        continue;
      }
      seenAddresses.add(addr);
      const nowIso = new Date().toISOString();
      entries.push({
        id: typeof obj.id === "string" && obj.id ? obj.id : addr,
        label: label.slice(0, MAX_SAVED_ADDRESS_LABEL_LENGTH),
        address: addr,
        createdAt: typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : nowIso,
        updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : nowIso,
      });
    }
    return entries;
  } catch {
    return [];
  }
}

export function writeSavedAddresses(entries: SavedAddressEntry[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(SAVED_ADDRESSES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore quota or serialization errors
  }
}

export function upsertSavedAddress(
  entries: SavedAddressEntry[],
  input: { label: string; address: string }
): SavedAddressEntry[] {
  const label = input.label.trim().slice(0, MAX_SAVED_ADDRESS_LABEL_LENGTH);
  const address = input.address.trim();

  if (!label) {
    throw new Error("Please enter a label for this address.");
  }
  if (!isValidSealNetAddress(address)) {
    throw new Error("Enter a valid SealNet S-address before saving.");
  }

  const nowIso = new Date().toISOString();
  const existing = entries.find((entry) => entry.address === address);
  if (existing) {
    return entries.map((entry) =>
      entry.address === address
        ? { ...entry, label, updatedAt: nowIso }
        : entry
    );
  }

  const newEntry: SavedAddressEntry = {
    id: `addr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    label,
    address,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return [newEntry, ...entries];
}

export function removeSavedAddress(
  entries: SavedAddressEntry[],
  addressOrId: string
): SavedAddressEntry[] {
  return entries.filter(
    (entry) => entry.id !== addressOrId && entry.address !== addressOrId
  );
}

export function findSavedAddressLabel(
  entries: SavedAddressEntry[],
  address: string
): string | undefined {
  const trimmed = address.trim();
  if (!trimmed) return undefined;
  return entries.find((entry) => entry.address === trimmed)?.label;
}
