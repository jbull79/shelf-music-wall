import type { JSX } from "react";

/**
 * The transport controls as plain white shapes. The ⏮ ⏸ ⏭ characters are drawn by whatever
 * font has them, and on the wall that is the colour emoji font -- yellow tiles (the owner, 2026-10-06).
 * An SVG in currentColor looks the same everywhere.
 */
export function TransportIcon(props: { kind: "previous" | "next" | "play" | "pause" }): JSX.Element {
  const shapes = {
    previous: <><rect x="4" y="5" width="2.5" height="14" /><path d="M20 5v14L8 12z" /></>,
    next: <><rect x="17.5" y="5" width="2.5" height="14" /><path d="M4 5v14l12-7z" /></>,
    play: <path d="M7 4v16l13-8z" />,
    pause: <><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"
         style={{ display: "block", margin: "0 auto" }}>{shapes[props.kind]}</svg>
  );
}
