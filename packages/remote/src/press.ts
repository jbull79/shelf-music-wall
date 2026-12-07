/**
 * What a tap feels like on the phone remote (2026-10-11: "pushing buttons on the remote has no
 * feedback, so you don't know it has actually happened").
 *
 * - The pressed look: remote.css styles `button:active`, but iPhone Safari only shows :active on a
 *   page that listens for touches, so an empty touchstart listener goes on the document.
 * - The busy look: the button just tapped is remembered here, and RemoteApp's `act` marks it
 *   `aria-busy` until the wall answers (remote.css dims it and ignores further taps, so a double
 *   tap cannot send twice).
 * - A tick: Android vibrates. iPhone Safari has no vibration for web pages; from iOS 18 toggling a
 *   switch-style checkbox gives a system haptic, so a hidden one is flipped on each tap. That is a
 *   quirk, not a promise -- if a later iOS drops it, the taps simply go quiet.
 */
let last: { el: HTMLButtonElement; at: number } | null = null;
let iosSwitch: HTMLLabelElement | null = null;

/** The button tapped a moment ago, for `act` to mark busy. Taken once. */
export function takePressed(now = performance.now()): HTMLButtonElement | null {
  const p = last;
  last = null;
  return p && now - p.at < 1000 ? p.el : null;
}

export function tick(nav: Navigator = navigator, doc: Document = document): void {
  if (typeof nav.vibrate === "function") { nav.vibrate(8); return; }
  if (!iosSwitch) {
    const label = doc.createElement("label");
    label.setAttribute("aria-hidden", "true");
    label.style.cssText = "position:fixed;left:-100px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
    const input = doc.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    label.appendChild(input);
    doc.body.appendChild(label);
    iosSwitch = label;
  }
  iosSwitch.click();
}

export function installPress(doc: Document = document): void {
  doc.addEventListener("touchstart", () => {}, { passive: true });
  // Capture, so this runs before the button's own handler (which calls act).
  doc.addEventListener("click", (e) => {
    const b = (e.target as Element | null)?.closest?.("button");
    if (!b || b.disabled) return;
    last = { el: b, at: performance.now() };
    tick();
  }, true);
}
