import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../test/render";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "./ThreadHoverCard";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./ui/shared-tooltip";

function Rows({ className, rowClassName }: { className: string; rowClassName: string }) {
  return (
    <SharedTooltipProvider>
      <div className={className}>
        {["First", "Second", "Third"].map((name) => (
          <ThreadHoverCardTrigger
            key={name}
            card={
              <div className="h-24 w-56">
                <div>{name} details</div>
              </div>
            }
            render={
              <div
                role="group"
                aria-label={name}
                className={`flex h-10 shrink-0 items-center justify-between ${rowClassName}`}
              />
            }
          >
            {name}
            <SharedTooltipTrigger
              side="top"
              label={`Settle ${name}`}
              render={<button type="button" className="px-2" />}
            >
              Settle
            </SharedTooltipTrigger>
          </ThreadHoverCardTrigger>
        ))}
      </div>
    </SharedTooltipProvider>
  );
}

// Wide enough for a card beside a narrow row.
async function useViewport() {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(800, 600);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

const box = (element: Element) => element.getBoundingClientRect();
const card = (name: string) =>
  page.getByText(`${name} details`).element().closest("[data-slot=tooltip-popup]")!;

it("opens beside a row with room for the card", async () => {
  await using _viewport = await useViewport();
  await using screen = await render(<Rows className="py-20" rowClassName="w-40" />);
  const row = screen.getByRole("group", { name: "First" });
  await userEvent.hover(row);
  await expect.element(page.getByText("First details")).toBeVisible();
  await expect
    .poll(() => box(card("First")).left - box(row.element()).right)
    .toBeGreaterThanOrEqual(0);
  expect(box(card("First")).left - box(row.element()).right).toBeLessThan(12);
});

it("opens below a row with no room beside it, inset across the row's width", async () => {
  await using _viewport = await useViewport();
  await using screen = await render(<Rows className="px-2 py-20" rowClassName="w-full" />);
  const first = screen.getByRole("group", { name: "First" });
  await userEvent.hover(first);
  await expect.element(page.getByText("First details")).toBeVisible();
  const rowBox = box(first.element());
  await expect.poll(() => box(card("First")).top).toBeGreaterThanOrEqual(rowBox.bottom);
  await expect.poll(() => box(card("First")).width).toBeCloseTo(rowBox.width - 8, 0);
  const cardBox = box(card("First"));
  expect(cardBox.top - rowBox.bottom).toBeLessThan(12);
  expect(cardBox.left).toBeCloseTo(rowBox.left + 4, 0);
});

it("closes a row's card at once when the pointer reaches one of the row's buttons", async () => {
  await using _viewport = await useViewport();
  await using screen = await render(<Rows className="px-2 py-20" rowClassName="w-full" />);
  const first = screen.getByRole("group", { name: "First" });
  await userEvent.hover(first);
  await expect.element(page.getByText("First details")).toBeVisible();
  const popup = card("First");

  const settle = first.getByRole("button", { name: "Settle" });
  await userEvent.hover(settle);
  await expect.element(page.getByText("First details")).not.toBeInTheDocument();
  await expect.element(page.getByText("Settle First")).toBeVisible();
  // The button's label opens as a popup of its own, above the button.
  const label = page.getByText("Settle First").element().closest("[data-slot=tooltip-popup]")!;
  expect(label).not.toBe(popup);
  await expect.poll(() => box(label).bottom).toBeLessThanOrEqual(box(settle.element()).top);
});

it("waits for a rest on each covered row instead of following a sweep", async () => {
  await using _viewport = await useViewport();
  await using screen = await render(<Rows className="px-2 py-20" rowClassName="w-full" />);
  await userEvent.hover(screen.getByRole("group", { name: "First" }));
  await expect.element(page.getByText("First details")).toBeVisible();

  const shown = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const name of ["Second", "Third"]) {
      if (document.body.textContent?.includes(`${name} details`)) shown.add(name);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  using _observer = { [Symbol.dispose]: () => observer.disconnect() };

  const third = screen.getByRole("group", { name: "Third" });
  {
    // Vitest ticks fake timers during a hover. Keep browser latency out of the rest time.
    using _timers = fakeTimers();
    const advance = vi.advanceTimersByTime.bind(vi);
    using _ticks = vi.spyOn(vi, "advanceTimersByTime").mockReturnValue(vi);
    await userEvent.hover(screen.getByRole("group", { name: "Second" }));

    // Allow a frame for removal, less than the close grace period.
    await act(() => advance(50));
    await expect.element(page.getByText("First details")).not.toBeInTheDocument();
    await act(() => advance(450));
    await userEvent.hover(third);

    // Neither row has had a full 600 ms rest.
    await act(() => advance(500));
    expect([...shown]).toEqual([]);
    await act(() => advance(100));
    // Let the entrance animation start on the next frame.
    await act(() => advance(50));
  }
  await expect.element(page.getByText("Third details")).toBeVisible();
  expect([...shown]).toEqual(["Third"]);
  await expect
    .poll(() => box(card("Third")).top)
    .toBeGreaterThanOrEqual(box(third.element()).bottom);
});

it("opens above a row with no room beside or below it", async () => {
  await using _viewport = await useViewport();
  await using screen = await render(
    <Rows className="flex h-screen flex-col justify-end px-2 pb-2" rowClassName="w-full" />,
  );
  const third = screen.getByRole("group", { name: "Third" });
  await userEvent.hover(third);
  await expect.element(page.getByText("Third details")).toBeVisible();
  await expect.poll(() => box(card("Third")).bottom).toBeLessThanOrEqual(box(third.element()).top);
});

it("lays a right-to-left thread title out right to left", async () => {
  const title = "إصلاح صفحة تسجيل الدخول في التطبيق";
  await using screen = await render(
    <ThreadHoverCard title={title}>
      <div>details</div>
    </ThreadHoverCard>,
  );

  await expect.element(screen.getByText(title)).toHaveAttribute("dir", "rtl");
});
