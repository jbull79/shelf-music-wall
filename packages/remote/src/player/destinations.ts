/**
 * How a destination reads to a person.
 *
 * Kept apart from the component because it is the part with decisions in it — what a speaker
 * that is switched off should look like, what the button says when nothing has been chosen —
 * and those are worth pinning down in tests rather than eyeballing on a wall.
 */

/** The wall's own output. Matches the server's id for it. */
export const BROWSER_DESTINATION = "browser";

export interface Destination {
  id: string;
  kind: "browser" | "sonos" | "local";
  name: string;
  detail: string;
  available: boolean;
  selected: boolean;
  /** Something true worth knowing before choosing it. Bluetooth is lossy and delayed. */
  caveat?: string;
  /** Not connected, but choosing it will try to connect (a paired Bluetooth speaker). */
  connectable?: boolean;
}

export interface DestinationView {
  id: string;
  icon: string;
  label: string;
  /** The second line: the model, or why it cannot be picked. */
  sub: string;
  selected: boolean;
  /** A speaker that is not answering cannot be switched to, so the row does not pretend. */
  disabled: boolean;
}

const ICONS: Record<Destination["kind"], string> = {
  browser: "🖥", sonos: "🔊", local: "🔈",
};

export function describeDestination(d: Destination): DestinationView {
  return {
    id: d.id,
    icon: ICONS[d.kind] ?? "🔊",
    label: d.name,
    // A remembered speaker that is off keeps its name and says what is wrong, because the
    // person looking at it turned it off and needs to recognise it to turn it back on.
    // The caveat wins the second line where there is one: "Bluetooth is lossy and slightly
    // delayed" is worth more at the moment of choosing than the model of the device.
    // A paired speaker's connection comes and goes, so a connected one says so (2026-10-08: the
    // headphones were playing and nothing on the wall said they were connected).
    sub: d.available && d.connectable ? `Connected · ${d.caveat ?? d.detail}`
      : d.available ? (d.caveat ?? d.detail)
      : d.connectable ? "Not connected"
      : d.kind === "local" ? d.detail
      : "Not responding",
    selected: d.selected,
    disabled: !d.available && !d.selected && !d.connectable,
  };
}

/**
 * What the button says when the picker is closed.
 *
 * The wall's own output is the default and the uninteresting case, so it gets the generic
 * word; anything else is named, because "the music is coming out of the Kitchen" is the fact
 * worth having on screen at a glance.
 */
export function currentLabel(destinations: Destination[]): string {
  const chosen = destinations.find((d) => d.selected);
  if (!chosen || chosen.kind === "browser") return "This screen";
  return chosen.available ? chosen.name : `${chosen.name} (offline)`;
}

/** True when there is a real choice to make. One destination is not a picker. */
export function worthShowing(destinations: Destination[]): boolean {
  return destinations.length > 1;
}
