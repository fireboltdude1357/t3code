import { expect, it } from "vite-plus/test";

import { isElement, isHTMLElement, isMouseEvent, isNode, isPointerEvent, isText } from "./domRealm";

it("recognizes nodes and events from another window", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const view = frame.contentWindow as Window & typeof globalThis;
  const other = view.document;
  const div = other.createElement("div");
  const svg = other.createElementNS("http://www.w3.org/2000/svg", "svg");
  const text = other.createTextNode("x");
  expect(div instanceof HTMLElement).toBe(false);

  expect([isNode(div), isElement(div), isHTMLElement(div), isText(div)]).toEqual([
    true,
    true,
    true,
    false,
  ]);
  expect([isElement(svg), isHTMLElement(svg)]).toEqual([true, false]);
  expect([isNode(text), isElement(text), isText(text)]).toEqual([true, false, true]);
  expect([isNode(view), isNode(null)]).toEqual([false, false]);

  const click = new view.MouseEvent("click", { shiftKey: true });
  const press = new view.PointerEvent("pointerdown", { pointerId: 3 });
  const key = new view.KeyboardEvent("keydown", { shiftKey: true });
  expect([isMouseEvent(click), isPointerEvent(click)]).toEqual([true, false]);
  expect([isMouseEvent(press), isPointerEvent(press)]).toEqual([true, true]);
  expect(isMouseEvent(key)).toBe(false);
});
