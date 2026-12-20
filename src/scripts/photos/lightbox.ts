/**
 * Full-screen photo viewer for /photography: arrow navigation, wheel/pinch zoom,
 * drag to pan, swipe to change photo, and for paired photos a slider that
 * uncovers the second photo over the first.
 *
 * The overlay is built in script rather than in the page markup because the CSP
 * forbids style attributes, and every transform here is per-photo state. The
 * grid links stay real <a href> to the largest rendition, so without JavaScript
 * a click still opens the photo.
 */

const MIN_SCALE = 1;
const MAX_SCALE = 6;
const WHEEL_SENSITIVITY = 0.0015;
/** Scale a double-click / double-tap jumps to. */
const DOUBLE_TAP_SCALE = 2.5;
/** Horizontal travel that counts as a swipe to the next photo. */
const SWIPE_THRESHOLD = 60;
/** Pointer travel above which a release is a drag, not a click. */
const DRAG_SLOP = 6;
/** Quiet time before the buttons fade out, leaving only the photo. */
const CONTROLS_IDLE_MS = 2500;
/** How far one arrow key press moves a focused slider handle. */
const SLIDER_KEY_STEP = 0.05;
/**
 * Where the slider opens: mostly the shown photo, with a strip of the partner
 * along the left edge, so it is obvious there is something to drag.
 */
const SLIDER_START = 0.1;

interface Slide {
  src: string;
  alt: string;
  width: number;
  height: number;
  /** Album this photo belongs to, for the caption. */
  album: string;
  /** 1-based position within that album, and the album's size. */
  positionInAlbum: number;
  albumSize: number;
  /** Camera details, pre-formatted by @lib/immich-loader. "" when unknown. */
  camera: string;
  lens: string;
  settings: string;
  /** Photo the slider uncovers over this one; "" when it has no partner. */
  reveal: string;
  revealAlt: string;
  /** Captions for the two sides of the slider. */
  shownLabel: string;
  revealedLabel: string;
}

/** The info panel and the button that reveals it. */
interface Info {
  button: HTMLButtonElement;
  root: HTMLElement;
  camera: HTMLElement;
  lens: HTMLElement;
  settings: HTMLElement;
}

/**
 * The before/after slider: the partner photo laid exactly over the shown one
 * and clipped at the divider, plus a caption either side of the handle.
 */
interface Slider {
  reveal: HTMLImageElement;
  divider: HTMLElement;
  handle: HTMLButtonElement;
  shownTag: HTMLElement;
  revealedTag: HTMLElement;
}

interface Lightbox {
  root: HTMLElement;
  stage: HTMLElement;
  img: HTMLImageElement;
  slider: Slider;
  counter: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  info: Info;
}

let ui: Lightbox | null = null;
let slides: Slide[] = [];
let index = 0;
let scale = 1;
let tx = 0;
let ty = 0;
/**
 * Whether the camera details are showing. Deliberately module state: someone who
 * asks for them once wants them on the next photo too, and for the rest of the
 * visit.
 */
let infoOpen = false;
/** Share of the photo's width, from the left, that shows the partner photo. */
let split = SLIDER_START;
/** The handle pulses once per visit, the first time a slider appears. */
let sliderHinted = false;
let idleTimer = 0;
let cleanups: (() => void)[] = [];

/**
 * Shows the buttons and starts the clock on hiding them again.
 *
 * Called from every sign of life — moving the pointer, pressing a key, touching
 * the screen, changing photo — so the controls are there whenever someone is
 * doing something and gone while they are just looking.
 */
function wakeControls(): void {
  if (!ui) return;
  ui.root.classList.remove("photo-lightbox-idle");
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    ui?.root.classList.add("photo-lightbox-idle");
  }, CONTROLS_IDLE_MS);
}

function button(className: string, label: string, glyph: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.setAttribute("aria-label", label);
  el.textContent = glyph;
  return el;
}

function line(className: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function build(): Lightbox {
  const root = document.createElement("div");
  root.className = "photo-lightbox photo-lightbox-closed";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Photo viewer");

  const stage = document.createElement("div");
  stage.className = "photo-lightbox-stage";

  const img = document.createElement("img");
  img.className = "photo-lightbox-img";
  img.draggable = false;
  stage.appendChild(img);
  const slider = buildSlider(stage);

  const close = button("photo-lightbox-close", "Close", "×");
  const prev = button("photo-lightbox-nav photo-lightbox-prev", "Previous photo", "‹");
  const next = button("photo-lightbox-nav photo-lightbox-next", "Next photo", "›");

  const info: Info = {
    button: button("photo-lightbox-info-btn", "Camera details", "i"),
    root: line("photo-lightbox-info"),
    camera: line("photo-lightbox-info-camera"),
    lens: line("photo-lightbox-info-lens"),
    settings: line("photo-lightbox-info-settings"),
  };
  info.button.title = "Camera details (i)";
  info.root.append(info.camera, info.lens, info.settings);

  const counter = document.createElement("div");
  counter.className = "photo-lightbox-counter";

  // The caption and the details share one bottom-centred column, so revealing
  // the details grows it upwards and the counter stays where it was.
  const meta = document.createElement("div");
  meta.className = "photo-lightbox-meta";
  meta.append(info.root, counter);

  root.append(stage, close, info.button, prev, next, meta);
  document.body.appendChild(root);

  const box: Lightbox = { root, stage, img, slider, counter, prev, next, info };

  close.addEventListener("click", closeLightbox);
  prev.addEventListener("click", () => show(index - 1));
  next.addEventListener("click", () => show(index + 1));
  info.button.addEventListener("click", toggleInfo);

  // Anywhere in the viewer, not just the stage, so a pointer resting over a
  // button still counts as being there.
  for (const event of ["pointermove", "pointerdown", "wheel"] as const) {
    root.addEventListener(event, wakeControls, { passive: true });
  }

  attachZoom(box);
  attachSlider(box);
  // The overlay copies the photo's laid-out box, which changes with the window.
  const resize = new ResizeObserver(syncSlider);
  resize.observe(img);
  cleanups.push(() => resize.disconnect());
  return box;
}

/**
 * Two chevrons pointing apart, drawn rather than typed: the site's font has no
 * such glyph, and the fallback fonts phones substitute each sit it at a
 * different size and off centre.
 */
function arrowsIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const attrs = {
    viewBox: "0 0 24 24",
    width: "20",
    height: "20",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2.2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  };
  for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M9 6l-6 6 6 6M15 6l6 6-6 6");
  svg.appendChild(path);
  return svg;
}

function buildSlider(stage: HTMLElement): Slider {
  const reveal = document.createElement("img");
  reveal.className = "photo-lightbox-reveal photo-hidden";
  reveal.draggable = false;

  const divider = line("photo-lightbox-divider photo-hidden");
  const handle = button("photo-lightbox-handle", "Compare", "");
  handle.appendChild(arrowsIcon());
  handle.setAttribute("role", "slider");
  handle.setAttribute("aria-valuemin", "0");
  handle.setAttribute("aria-valuemax", "100");
  divider.appendChild(handle);

  // Inside the handle, so they follow it; aria-hidden because the handle's
  // label already says what dragging does.
  const revealedTag = line("photo-lightbox-tag photo-lightbox-tag-revealed");
  const shownTag = line("photo-lightbox-tag photo-lightbox-tag-shown");
  for (const tag of [revealedTag, shownTag]) tag.setAttribute("aria-hidden", "true");
  handle.append(revealedTag, shownTag);
  stage.append(reveal, divider);
  return { reveal, divider, handle, shownTag, revealedTag };
}

/**
 * The part of the photo's box the picture is actually drawn in, on screen:
 * object-fit: contain letterboxes it, so on a wide window the box is wider than
 * the photo, and the slider has to work in the photo, not the bars beside it.
 */
function drawnArea(img: HTMLImageElement, slide: Slide): { local: DOMRect; screen: DOMRect } {
  const bw = img.offsetWidth;
  const bh = img.offsetHeight;
  const aspect = slide.width / slide.height || bw / bh;
  const w = Math.min(bw, bh * aspect);
  const h = Math.min(bh, bw / aspect);
  const local = new DOMRect((bw - w) / 2, (bh - h) / 2, w, h);
  // The transform is a translate and a uniform scale, so the box's on-screen
  // rectangle scales the local one.
  const box = img.getBoundingClientRect();
  const k = box.width / bw || 1;
  return { local, screen: new DOMRect(box.left + local.x * k, box.top + local.y * k, w * k, h * k) };
}

function setSplit(value: number): void {
  split = Math.min(1, Math.max(0, value));
  ui?.slider.handle.classList.remove("photo-lightbox-handle-hint");
  syncSlider();
}

/**
 * Dragging the divider (the line or its handle) moves the split. It never
 * reaches the stage, whose handlers would read the same drag as a pan or as a
 * swipe to the next photo.
 */
function attachSlider(box: Lightbox): void {
  const { divider, handle } = box.slider;
  let dragging = false;
  const follow = (e: PointerEvent) => {
    const slide = slides[index];
    if (!slide) return;
    const { screen } = drawnArea(box.img, slide);
    setSplit((e.clientX - screen.left) / screen.width);
  };

  divider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    divider.setPointerCapture(e.pointerId);
    dragging = true;
    follow(e);
  });
  divider.addEventListener("pointermove", (e) => {
    if (dragging) follow(e);
  });
  const stop = () => {
    dragging = false;
  };
  divider.addEventListener("pointerup", stop);
  divider.addEventListener("pointercancel", stop);
  // Neither a click nor a double click on the slider is meant for the stage,
  // which would close the viewer or zoom.
  divider.addEventListener("click", (e) => e.stopPropagation());
  divider.addEventListener("dblclick", (e) => e.stopPropagation());

  // A focused handle takes the arrow keys, which otherwise change photo.
  handle.addEventListener("keydown", (e) => {
    const moves: Record<string, number> = {
      ArrowLeft: split - SLIDER_KEY_STEP,
      ArrowRight: split + SLIDER_KEY_STEP,
      Home: 0,
      End: 1,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    e.stopPropagation();
    wakeControls();
    setSplit(moves[e.key]!);
  });
}

/**
 * Lays the partner photo exactly over the shown one — the same box and the same
 * zoom transform — clips it at the split, and puts the divider and captions on
 * the screen position that split has. Called after anything that moves the
 * photo.
 */
function syncSlider(): void {
  if (!ui) return;
  const { img, stage } = ui;
  const { reveal, divider, handle, shownTag, revealedTag } = ui.slider;
  const slide = slides[index];
  const on = Boolean(slide?.reveal);
  for (const el of [reveal, divider]) el.classList.toggle("photo-hidden", !on);
  if (!on || !slide) return;

  // offset* is the box before the transform, which is what both share.
  reveal.style.left = `${img.offsetLeft}px`;
  reveal.style.top = `${img.offsetTop}px`;
  reveal.style.width = `${img.offsetWidth}px`;
  reveal.style.height = `${img.offsetHeight}px`;
  reveal.style.transform = img.style.transform;
  const { local, screen: photo } = drawnArea(img, slide);
  // In the box's own pixels, which the zoom transform then scales with it.
  reveal.style.clipPath = `inset(0 ${img.offsetWidth - (local.x + split * local.width)}px 0 0)`;

  const box = stage.getBoundingClientRect();
  const x = photo.left - box.left + split * photo.width;
  const top = Math.max(photo.top, box.top) - box.top;
  const bottom = Math.min(photo.bottom, box.bottom) - box.top;
  divider.style.transform = `translateX(${x}px)`;
  divider.style.top = `${top}px`;
  divider.style.height = `${Math.max(0, bottom - top)}px`;
  // The line sits exactly on the split; the handle stays whole on screen even
  // when the split is at the very edge of a photo that fills the width.
  const half = handle.offsetWidth / 2;
  handle.style.marginLeft = `${Math.min(box.width - half, Math.max(half, x)) - x}px`;
  handle.setAttribute("aria-valuenow", String(Math.round(split * 100)));
  handle.setAttribute("aria-valuetext", `${Math.round(split * 100)}% ${slide.revealedLabel}`);

  // Each caption while its side is open and it fits on screen beside the
  // handle. It may hang into the margin around the photo: it has a backdrop of
  // its own.
  const knob = handle.getBoundingClientRect();
  const gap = 8;
  const roomLeft = knob.left - box.left;
  const roomRight = box.right - knob.right;
  revealedTag.classList.toggle("photo-lightbox-tag-off", split < 0.05 || roomLeft < revealedTag.offsetWidth + gap);
  shownTag.classList.toggle("photo-lightbox-tag-off", split > 0.95 || roomRight < shownTag.offsetWidth + gap);
}

/** Reflects `infoOpen` onto the panel and its button. */
function applyInfo(): void {
  if (!ui) return;
  const slide = slides[index];
  const has = Boolean(slide && (slide.camera || slide.lens || slide.settings));
  ui.info.button.classList.toggle("photo-hidden", !has);
  ui.info.button.classList.toggle("photo-lightbox-info-btn-on", has && infoOpen);
  ui.info.button.setAttribute("aria-pressed", String(has && infoOpen));
  ui.info.root.classList.toggle("photo-hidden", !(has && infoOpen));
}

function toggleInfo(): void {
  infoOpen = !infoOpen;
  applyInfo();
}

function applyTransform(): void {
  if (!ui) return;
  ui.img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  ui.img.classList.toggle("photo-lightbox-img-zoomed", scale > MIN_SCALE);
  syncSlider();
}

/** Keeps the photo from being panned away from the stage once zoomed in. */
function clampPan(): void {
  if (!ui) return;
  const maxX = Math.max(0, (ui.img.clientWidth * scale - ui.stage.clientWidth) / 2);
  const maxY = Math.max(0, (ui.img.clientHeight * scale - ui.stage.clientHeight) / 2);
  tx = Math.min(maxX, Math.max(-maxX, tx));
  ty = Math.min(maxY, Math.max(-maxY, ty));
}

/**
 * Zooms to `nextScale` keeping the point under (px, py) — viewport coordinates —
 * pinned in place. The image is centred by flex layout, so its untransformed
 * centre is the stage centre.
 */
function zoomTo(nextScale: number, px: number, py: number): void {
  if (!ui) return;
  const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
  const rect = ui.stage.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  tx = px - cx - ((px - cx - tx) * clamped) / scale;
  ty = py - cy - ((py - cy - ty) * clamped) / scale;
  scale = clamped;

  if (scale === MIN_SCALE) {
    tx = 0;
    ty = 0;
  }
  clampPan();
  applyTransform();
}

function resetTransform(): void {
  scale = MIN_SCALE;
  tx = 0;
  ty = 0;
  applyTransform();
}

function attachZoom(box: Lightbox): void {
  const { stage } = box;

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomTo(scale * Math.exp(-e.deltaY * WHEEL_SENSITIVITY), e.clientX, e.clientY);
    },
    { passive: false },
  );

  stage.addEventListener("dblclick", (e) => {
    e.preventDefault();
    if (scale > MIN_SCALE) resetTransform();
    else zoomTo(DOUBLE_TAP_SCALE, e.clientX, e.clientY);
  });

  // Pointer events cover mouse drag, single-finger swipe/pan and two-finger
  // pinch with one code path.
  const active = new Map<number, { x: number; y: number }>();
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;
  let pinchDistance = 0;
  let pinchScale = 1;
  let moved = 0;

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    stage.setPointerCapture(e.pointerId);
    active.set(e.pointerId, { x: e.clientX, y: e.clientY });
    startX = e.clientX;
    startY = e.clientY;
    startTx = tx;
    startTy = ty;
    moved = 0;
    if (active.size === 2) {
      const [a, b] = [...active.values()];
      pinchDistance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      pinchScale = scale;
    }
  });

  stage.addEventListener("pointermove", (e) => {
    if (!active.has(e.pointerId)) return;
    active.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (active.size >= 2) {
      const [a, b] = [...active.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (pinchDistance > 0) {
        zoomTo(
          (pinchScale * distance) / pinchDistance,
          (a!.x + b!.x) / 2,
          (a!.y + b!.y) / 2,
        );
      }
      return;
    }

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    moved = Math.max(moved, Math.hypot(dx, dy));
    if (scale > MIN_SCALE) {
      tx = startTx + dx;
      ty = startTy + dy;
      clampPan();
      applyTransform();
    }
  });

  const onPointerUp = (e: PointerEvent) => {
    if (!active.delete(e.pointerId)) return;
    if (active.size < 2) pinchDistance = 0;
    // At 1x a horizontal drag is a swipe between photos.
    if (scale === MIN_SCALE && active.size === 0) {
      const dx = e.clientX - startX;
      if (Math.abs(dx) > SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(e.clientY - startY)) {
        show(index + (dx < 0 ? 1 : -1));
      }
    }
  };
  stage.addEventListener("pointerup", onPointerUp);
  stage.addEventListener("pointercancel", onPointerUp);

  // A click on the backdrop closes the viewer, but a pan that happens to end on
  // the backdrop must not: releasing a drag outside the photo still fires a
  // click whose target is the stage.
  stage.addEventListener("click", (e) => {
    if (e.target === stage && moved <= DRAG_SLOP) closeLightbox();
  });
}

function preload(i: number): void {
  const slide = slides[i];
  if (!slide) return;
  const img = new Image();
  img.src = slide.src;
}

function show(next: number): void {
  if (!ui || slides.length === 0) return;
  index = (next + slides.length) % slides.length;
  const slide = slides[index]!;

  ui.img.src = slide.src;
  ui.img.alt = slide.alt;
  ui.img.width = slide.width;
  ui.img.height = slide.height;
  showSlider(slide);
  // Named album plus the position inside it, rather than a page-wide count:
  // arrows run across album boundaries, so this is what says where you are and
  // makes crossing into the next album legible instead of abrupt.
  ui.counter.textContent = `${slide.album} · ${slide.positionInAlbum} / ${slide.albumSize}`;
  const single = slides.length < 2;
  ui.prev.classList.toggle("photo-hidden", single);
  ui.next.classList.toggle("photo-hidden", single);

  // Each line collapses on its own: a phone photo has settings but no lens.
  for (const [el, text] of [
    [ui.info.camera, slide.camera],
    [ui.info.lens, slide.lens],
    [ui.info.settings, slide.settings],
  ] as const) {
    el.textContent = text;
    el.classList.toggle("photo-hidden", !text);
  }
  applyInfo();

  resetTransform();
  wakeControls();
  preload(index + 1);
  preload(index - 1);
}

/**
 * Resets the slider for a newly shown photo. The partner is only fetched once
 * the shown photo has loaded: it is invisible until someone drags, and should
 * not compete with the photo that is.
 */
function showSlider(slide: Slide): void {
  if (!ui) return;
  const { img } = ui;
  const { reveal, handle, shownTag, revealedTag } = ui.slider;
  split = SLIDER_START;
  reveal.removeAttribute("src");
  if (!slide.reveal) return;

  reveal.alt = slide.revealAlt;
  shownTag.textContent = slide.shownLabel;
  revealedTag.textContent = slide.revealedLabel;
  handle.setAttribute("aria-label", `Drag to compare with ${slide.revealedLabel.toLowerCase()}`);
  if (!sliderHinted) {
    sliderHinted = true;
    handle.classList.add("photo-lightbox-handle-hint");
  }
  const load = () => {
    if (ui && slides[index]?.reveal === slide.reveal) ui.slider.reveal.src = slide.reveal;
  };
  if (img.complete) load();
  else img.addEventListener("load", load, { once: true });
}

function onKeyDown(e: KeyboardEvent): void {
  if (!ui || ui.root.classList.contains("photo-lightbox-closed")) return;
  wakeControls();
  switch (e.key) {
    case "Escape":
      closeLightbox();
      break;
    case "ArrowRight":
      show(index + 1);
      break;
    case "ArrowLeft":
      show(index - 1);
      break;
    case "+":
    case "=":
      zoomTo(scale * 1.4, innerWidth / 2, innerHeight / 2);
      break;
    case "-":
      zoomTo(scale / 1.4, innerWidth / 2, innerHeight / 2);
      break;
    case "0":
      resetTransform();
      break;
    case "i":
    case "I":
      toggleInfo();
      break;
    default:
      return;
  }
  e.preventDefault();
}

/**
 * Every photo on the page, in document order, flattened across albums.
 *
 * The list deliberately spans albums: arrowing past the last photo of one album
 * continues into the first of the next, rather than looping back to where you
 * started. Only the very end of the last album wraps round to the beginning.
 */
function collectSlides(): Slide[] {
  const all: Slide[] = [];
  for (const album of document.querySelectorAll<HTMLElement>(".photo-album")) {
    const name = album.dataset.albumTitle ?? "";
    const items = [...album.querySelectorAll<HTMLElement>(".photo-item")];
    items.forEach((el, i) => {
      all.push({
        src: el.dataset.full ?? "",
        alt: el.querySelector("img")?.alt ?? "",
        width: Number(el.dataset.fullWidth) || 0,
        height: Number(el.dataset.fullHeight) || 0,
        album: name,
        positionInAlbum: i + 1,
        albumSize: items.length,
        camera: el.dataset.exifCamera ?? "",
        lens: el.dataset.exifLens ?? "",
        settings: el.dataset.exifSettings ?? "",
        reveal: el.dataset.reveal ?? "",
        revealAlt: el.dataset.revealAlt ?? "",
        shownLabel: album.dataset.sliderShown ?? "",
        revealedLabel: album.dataset.sliderRevealed ?? "",
      });
    });
  }
  return all;
}

function openLightbox(start: number): void {
  ui ??= build();
  slides = collectSlides();

  ui.root.classList.remove("photo-lightbox-closed");
  document.documentElement.classList.add("photo-lightbox-open");
  show(start);
}

export function closeLightbox(): void {
  if (!ui) return;
  clearTimeout(idleTimer);
  ui.root.classList.add("photo-lightbox-closed");
  ui.root.classList.remove("photo-lightbox-idle");
  document.documentElement.classList.remove("photo-lightbox-open");
  // Dropping the source stops a large in-flight rendition from downloading
  // after the viewer is gone.
  ui.img.removeAttribute("src");
  ui.slider.reveal.removeAttribute("src");
  resetTransform();
}

export function initLightbox(): void {
  teardownLightbox();

  // One page-wide index, so the viewer opens at the right photo in a list that
  // already spans every album.
  const items = [...document.querySelectorAll<HTMLElement>(".photo-album .photo-item")];
  items.forEach((item, i) => {
    const onClick = (e: MouseEvent) => {
      // Let modified clicks open the rendition in a new tab as usual.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      openLightbox(i);
    };
    item.addEventListener("click", onClick);
    cleanups.push(() => item.removeEventListener("click", onClick));
  });

  document.addEventListener("keydown", onKeyDown);
  cleanups.push(() => document.removeEventListener("keydown", onKeyDown));
}

/**
 * Client-side navigation keeps this module's state but replaces <body>, which
 * detaches the overlay. Dropping the reference forces the next visit to build a
 * fresh one; keeping it would leave `ui` pointing at an element that is no
 * longer in the document, and the viewer would silently never appear.
 */
export function teardownLightbox(): void {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  closeLightbox();
  ui?.root.remove();
  ui = null;
  slides = [];
}
