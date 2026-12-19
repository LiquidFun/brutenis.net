/**
 * Immich albums rendered on /photography, in the order they appear here.
 *
 * The share keys are public on purpose: these are read-only "public share"
 * links, and the site self-hosts resized copies of the photos anyway (see
 * src/lib/immich-loader.ts), so nothing here is fetched by a visitor's browser.
 * Revoking a link in Immich only breaks the *next* build, not the live page.
 */
export interface PhotoAlbumSource {
  /** Public share URL, e.g. https://photos.brutenis.net/share/<key> */
  shareUrl: string;
  /** Overrides the album name Immich reports. */
  title?: string;
  /**
   * Output directory + content-collection id. Derived from the title when
   * omitted, which means renaming the album in Immich moves the files; set it
   * explicitly to keep them stable.
   */
  slug?: string;
  /**
   * Turns pairs of photos into one photo with a before/after slider in the
   * lightbox. `<name>-<shown>.jpg` is what the grid and the viewer show;
   * `<name>-<revealed>.jpg` is laid exactly over it and uncovered by dragging
   * the slider, and never appears as a photo of its own. Both must have the
   * same dimensions. A revealed file without its partner is shown as an
   * ordinary photo. Albums without this option are never paired.
   */
  slider?: {
    /** Filename tag of the photo shown by default, e.g. "uv" for A6700631-uv.jpg. */
    shown: string;
    /** Filename tag of the photo under the slider, e.g. "normal". */
    revealed: string;
    /** Captions for either side of the slider. */
    shownLabel: string;
    revealedLabel: string;
  };
}

export const photoAlbums: PhotoAlbumSource[] = [
  // Beyond Violet: UV photos, each with the same spot in normal light under a slider
  {
    shareUrl:
      "https://photos.brutenis.net/share/YbkCKCEf02iU8vitW2uij7zc6_C9EgKhWkAO083ViF96xrS_yTx1AGHBIWg1xcsv6Yo",
    slider: { shown: "uv", revealed: "normal", shownLabel: "UV fluorescence", revealedLabel: "Normal light" },
  },
  // Karlsruhe
  {
    shareUrl:
      "https://photos.brutenis.net/share/61f17wuI-0Z7VImz26nwodtWBZnLYr7yxbtlEXzwBug3hXYk1pysvYjaeHieHaf9vvA",
  },
  // Sagrada Família
  {
    shareUrl:
      "https://photos.brutenis.net/share/mMaIynI2hSM-cuIeRGfpzgp-Wyrvr6TcUwXu9JIBLmk1culMaOK79k4kgbEnYNiywKM",
  },
  // Barcelona
  {
    shareUrl:
      "https://photos.brutenis.net/share/D2xCOlb0q1yls10FWWSgDI89IzBGUDwNWG1aIl3JtpiqHRHH8ma8V0wm92aWAEvv7wc",
  },
  // The World in Little
  {
    shareUrl:
      "https://photos.brutenis.net/share/i2w3d0N_M7-kEmctaq4ziGiZv2Uch-00X9PVgUqDQDQPvEPNlelvfBYlgH5cShc04i0"
  },
  // Industrial
  {
    shareUrl:
      "https://photos.brutenis.net/share/XJ5Hp2KgNty4A8VHKx766eQYrv5NR3jwu5wkbJy7ZEVwwwYE8RbWQu92mupOYB5AKnw",
  },
];
