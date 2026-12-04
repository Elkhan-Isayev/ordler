/** PostgreSQL WAL positions ("16/B374D848") as comparable numbers. */
export function parseLsn(value: string): bigint {
  const match = /^([0-9A-Fa-f]{1,8})\/([0-9A-Fa-f]{1,8})$/.exec(value.trim());
  if (!match) throw new Error(`Invalid LSN: ${value}`);
  return (BigInt(`0x${match[1]}`) << 32n) | BigInt(`0x${match[2]}`);
}

/** Whether a server that replayed up to `replayed` has everything written up to `needed`. */
export function hasReplayed(replayed: string, needed: string): boolean {
  return parseLsn(replayed) >= parseLsn(needed);
}
