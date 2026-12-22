import type { DeviceSerialChange, StoreWithAssets } from "@/types/database";

/**
 * The change that put the store's current DVR in place. `history` is newest
 * first. Returns nothing when the newest row doesn't match the current serial,
 * so an export never pairs the current serial with an unrelated old one.
 */
export function currentSerialChange(store: StoreWithAssets, history: DeviceSerialChange[]): DeviceSerialChange | undefined {
  const latest = history.find((h) => h.store_id === store.id);
  return latest && latest.new_serial === store.asset?.nvr_serial ? latest : undefined;
}
