/** The parts that feed a circuit: a click on one while it runs offers to cut
 *  the power, which goes for the whole circuit. */
const POWER_SOURCES: ReadonlySet<string> = new Set([
  'battery-9v',
  'battery-aa',
  'battery-coin-cell',
  'power-supply',
]);

export const isPowerSource = (metadataId: string): boolean => POWER_SOURCES.has(metadataId);
