/**
 * displayPower: the displays while the project's power is cut (setProjectPower).
 *
 * Every part attaches again as the power goes and as it comes back, and a
 * display that attaches without power shows nothing and forgets what it held.
 * An e-paper is not one of these: it keeps its picture.
 */
import { useSimulatorStore } from '../../store/useSimulatorStore';

export function powerIsCut(): boolean {
  return useSimulatorStore.getState().powerCut === true;
}

/** What each darkened backlight was before the cut. */
const darkened = new WeakMap<object, unknown>();

/** Turns `el`'s backlight off without power, and back as it was with it. */
export function backlightFollowsPower(el: { backlight?: unknown }): void {
  if (powerIsCut()) {
    if (!darkened.has(el)) darkened.set(el, el.backlight);
    el.backlight = false;
  } else if (darkened.has(el)) {
    el.backlight = darkened.get(el);
    darkened.delete(el);
  }
}
