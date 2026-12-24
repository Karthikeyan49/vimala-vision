/**
 * One stable colour per hub, shared by all three coverage drawings.
 *
 * Keyed on the hub's position in the sorted list rather than on its id, so the
 * same hub keeps the same colour between the block view, the branch diagram and
 * the map — switching drawing must not re-colour the network, or the comparison
 * the user is trying to make gets harder rather than easier.
 *
 * Twelve hues, walked in a rotation that puts adjacent hubs in visibly
 * different colours. 43 hubs means colours repeat; that is fine because a hub
 * is always labelled, and the colour is there to group an area with its hub
 * locally, not to be a unique identifier across the whole map.
 */
const HUES = [201, 12, 152, 271, 42, 340, 187, 96, 24, 300, 172, 62];

export interface HubColour {
  /** Solid, for markers, dots and text on light ground. */
  stroke: string;
  /** Translucent, for territory fills. */
  fill: string;
  /** Very light, for card and chip backgrounds. */
  wash: string;
  /**
   * The same hue at an arbitrary alpha.
   *
   * Built by string interpolation rather than CSS `hsl(from …)` relative
   * colour syntax: that syntax is still missing from enough shipped browsers
   * that a chip would render with no background at all where it is absent,
   * and a silently-invisible weighting is worse than a slightly wordier helper.
   */
  at: (alpha: number) => string;
}

export function hubColour(index: number): HubColour {
  const h = HUES[index % HUES.length];
  // Nudge lightness on each full rotation so the 13th hub is not identical to
  // the 1st when both happen to be on screen.
  const cycle = Math.floor(index / HUES.length);
  const l = 42 - cycle * 6;
  return {
    stroke: `hsl(${h} 68% ${l}%)`,
    fill:   `hsl(${h} 68% ${l}% / 0.18)`,
    wash:   `hsl(${h} 68% ${l}% / 0.08)`,
    at:     (a: number) => `hsl(${h} 68% ${l}% / ${a})`,
  };
}
