/**
 * Grid preview for slider pairs on /photography: hovering the corner icon of a
 * tile shows the partner photo in place of the shown one, the way the
 * lightbox's slider does at full size. On a touchscreen, where nothing hovers,
 * tapping the icon flips between the two instead of opening the viewer.
 *
 * The partner is only fetched once the pointer is on its tile; until then its
 * <img> carries no source at all. Once it has arrived, the corner shows a
 * glimpse of it while the tile is hovered, so the icon reads as ready before
 * it is reached.
 */

let cleanups: (() => void)[] = [];

export function initPeek(): void {
  teardownPeek();

  for (const icon of document.querySelectorAll<HTMLElement>(".photo-item .photo-peek")) {
    const item = icon.closest<HTMLElement>(".photo-item")!;
    const reveal = item.querySelector<HTMLImageElement>(".photo-item-reveal");
    const shown = item.querySelector<HTMLImageElement>("img:not(.photo-item-reveal)");
    if (!reveal) continue;

    const load = () => {
      if (reveal.srcset) return;
      // The grid has set the shown photo's exact display width by now, so
      // the partner picks the same rendition.
      reveal.sizes = shown?.sizes ?? "";
      reveal.srcset = reveal.dataset.srcset ?? "";
      // A failed load just goes without the glimpse.
      reveal.decode().then(
        () => item.classList.add("photo-item-ready"),
        () => {},
      );
    };
    const peek = (on: boolean) => {
      if (on) load();
      item.classList.toggle("photo-item-peeking", on);
    };
    const onItemEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") load();
    };
    const onEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") peek(true);
    };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === "mouse") peek(false);
    };
    // The icon sits inside the tile's link: a click on it must neither open
    // the lightbox (whose listener is on the link) nor follow the href.
    const onClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!matchMedia("(hover: hover)").matches) peek(!item.classList.contains("photo-item-peeking"));
    };

    item.addEventListener("pointerenter", onItemEnter);
    icon.addEventListener("pointerenter", onEnter);
    icon.addEventListener("pointerleave", onLeave);
    icon.addEventListener("click", onClick);
    cleanups.push(() => {
      item.removeEventListener("pointerenter", onItemEnter);
      icon.removeEventListener("pointerenter", onEnter);
      icon.removeEventListener("pointerleave", onLeave);
      icon.removeEventListener("click", onClick);
    });
  }
}

export function teardownPeek(): void {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
}
