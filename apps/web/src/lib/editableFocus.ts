import { isForwardingKey } from "./forwardedKeyScope";
import { isElementOfAnyWindow } from "./ownerWindow";

const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");

/**
 * Includes focused descendants of open shadow roots, whose key events target the host. With no
 * target it reads the main document's focus, which a key forwarded from the popout never has.
 */
export function isEditableFocused(target?: EventTarget | null): boolean {
  if (target === undefined && isForwardingKey()) return false;
  const focused = target === undefined ? document.activeElement : target;
  let element = isElementOfAnyWindow(focused) ? focused : null;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element !== null && element.closest(EDITABLE_SELECTOR) !== null;
}
