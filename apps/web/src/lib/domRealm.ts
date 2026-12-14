// Nodes and events from the popped-out sidebar's window fail `instanceof` against this
// window's classes, so these checks read the DOM's own type markers instead.

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

export function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    typeof value.nodeType === "number"
  );
}

export function isElement(value: unknown): value is Element {
  return isNode(value) && value.nodeType === Node.ELEMENT_NODE;
}

export function isHTMLElement(value: unknown): value is HTMLElement {
  return isElement(value) && value.namespaceURI === HTML_NAMESPACE;
}

export function isText(value: unknown): value is Text {
  return isNode(value) && value.nodeType === Node.TEXT_NODE;
}

export function isMouseEvent(event: Event): event is MouseEvent {
  return "clientX" in event && "shiftKey" in event;
}

export function isPointerEvent(event: Event): event is PointerEvent {
  return isMouseEvent(event) && "pointerId" in event;
}
