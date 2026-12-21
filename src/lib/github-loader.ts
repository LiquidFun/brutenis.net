import type { Loader } from "astro/loaders";
import { marked } from "marked";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

const PROFILE_README_URL =
  "https://raw.githubusercontent.com/LiquidFun/LiquidFun/master/README.md";

interface ParsedEntry {
  href: string;
  title: string;
  description: string;
  imgUrl: string;
  repo: string | null; // owner/repo from a github href or a data-repo attribute, null otherwise
  playUrl: string | null; // data-play attribute for embeddable games
}

/** Parse the profile README HTML to extract project/game entries between two h2 headings */
function parseSection(readmeHtml: string, sectionTitle: string): ParsedEntry[] {
  // Find section start
  const sectionRegex = new RegExp(
    `<h2[^>]*>${sectionTitle}</h2>([\\s\\S]*?)(?=<h2|$)`,
  );
  const sectionMatch = readmeHtml.match(sectionRegex);
  if (!sectionMatch) return [];

  const sectionHtml = sectionMatch[1];

  // Extract all <a> tags with title and img
  const entryRegex =
    /<a\s+href="([^"]+)"\s+title="([^"]+)"([^>]*)>\s*<img\s+src="([^"]+)"[^>]*>\s*<\/a>/gi;
  const entries: ParsedEntry[] = [];
  let match;

  while ((match = entryRegex.exec(sectionHtml)) !== null) {
    const href = match[1];
    const titleAttr = match[2];
    const extraAttrs = match[3];
    const imgUrl = match[4];

    // Parse title: "Name - description | team info" or "Name - description"
    const titleParts = titleAttr.split(" - ");
    const name = titleParts[0].trim();
    const rest = titleParts.slice(1).join(" - ").trim();

    // Extract repo from github URL, or from data-repo for a tile that links
    // somewhere else but still has a repo behind it
    const repoMatch = href.match(
      /github\.com\/([^/]+\/[^/]+)/,
    );
    const repoAttrMatch = extraAttrs.match(/data-repo="([^"]+)"/);
    const repo = repoMatch
      ? repoMatch[1].replace(/\/$/, "")
      : repoAttrMatch ? repoAttrMatch[1] : null;

    // Extract data-play attribute
    const playMatch = extraAttrs.match(/data-play="([^"]+)"/);
    const playUrl = playMatch ? playMatch[1] : null;

    entries.push({
      href,
      title: name,
      description: rest || name,
      imgUrl,
      repo,
      playUrl,
    });
  }

  return entries;
}

/** Convert github blob URL to raw content URL */
function blobToRaw(url: string): string {
  return url
    .replace("github.com", "raw.githubusercontent.com")
    .replace("/blob/", "/");
}

/** First image URL in a processed README body (markdown or <img>), if any */
export function firstImage(body: string): string | undefined {
  const md = body.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/);
  if (md) return md[1];
  const html = body.match(/<img[^>]+src="(https?:\/\/[^"]+)"/i);
  return html?.[1];
}

/** Slugify a title into a URL-safe id */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Fetch a repo's README, process it, and return body + html */
export async function fetchReadme(
  repo: string,
  logger: { warn: (msg: string) => void },
): Promise<{ body: string; html: string }> {
  const fallback = { body: "", html: "" };
  try {
    const url = `https://raw.githubusercontent.com/${repo}/HEAD/README.md`;
    const resp = await fetch(url);
    if (!resp.ok) {
      logger.warn(`README fetch failed for ${repo}: ${resp.status}`);
      return fallback;
    }

    let body = await resp.text();

    // Remove title heading (markdown # or HTML <h1>)
    body = body.replace(/^#\s+.+\n*/m, "");
    body = body.replace(/<h1[^>]*>[\s\S]*?<\/h1>\s*/gi, "");

    // Rewrite relative image markdown to absolute GitHub URLs
    body = body.replace(
      /!\[([^\]]*)\]\((?!https?:\/\/)([^)]+)\)/g,
      (_, alt, path) => {
        const clean = path.replace(/^\.\//, "");
        return `![${alt}](https://raw.githubusercontent.com/${repo}/HEAD/${clean})`;
      },
    );

    // Rewrite HTML img src
    body = body.replace(/src="(?!https?:\/\/)([^"]+)"/g, (_, path) => {
      const clean = path.replace(/^\.\//, "");
      return `src="https://raw.githubusercontent.com/${repo}/HEAD/${clean}"`;
    });

    // Rewrite relative markdown links
    body = body.replace(
      /\[([^\]]*)\]\((?!https?:\/\/|#)([^)]+)\)/g,
      (_, text, path) => {
        const clean = path.replace(/^\.\//, "");
        return `[${text}](https://github.com/${repo}/blob/HEAD/${clean})`;
      },
    );

    // Convert bare GitHub user-attachments URLs to inline video elements
    body = body.replace(
      /^(https:\/\/github\.com\/user-attachments\/assets\/[^\s]+)$/gm,
      (_, url) =>
        `<video src="${url}" controls autoplay loop muted playsinline></video>`,
    );

    const html = await marked.parse(body);
    return { body, html };
  } catch (e) {
    logger.warn(`Error fetching README for ${repo}: ${e}`);
    return fallback;
  }
}

/** Download an image to public/ and return the local path */
async function downloadImage(
  imgUrl: string,
  dir: string,
  logger: { warn: (msg: string) => void },
): Promise<string | undefined> {
  try {
    const rawUrl = blobToRaw(imgUrl);
    // basename() before decodeURIComponent() was the wrong way round: a URL
    // ending in "%2e%2e%2fetc%2fpasswd" survives basename intact and only
    // becomes "../etc/passwd" after decoding, so writeFileSync escaped public/.
    // Decode first, then take the basename of the decoded value, then check
    // that nothing path-like is left.
    const decoded = decodeURIComponent(new URL(rawUrl).pathname);
    const filename = basename(decoded);
    if (!filename || filename === "." || filename === ".." || filename.includes("/")) {
      logger.warn(`Skipping image with a suspicious filename: ${rawUrl}`);
      return undefined;
    }
    const localPath = join(dir, filename);
    // Strip "public/" prefix for the web-serving path
    const publicPath = "/" + dir.replace(/^public\//, "") + "/" + filename;

    if (existsSync(localPath)) return publicPath;

    const resp = await fetch(rawUrl);
    if (!resp.ok) {
      logger.warn(`Image download failed: ${rawUrl} (${resp.status})`);
      return undefined;
    }

    mkdirSync(dir, { recursive: true });
    const buffer = Buffer.from(await resp.arrayBuffer());
    writeFileSync(localPath, buffer);
    return publicPath;
  } catch (e) {
    logger.warn(`Image download error: ${e}`);
    return undefined;
  }
}

/**
 * Unauthenticated api.github.com allows 60 requests/hour per IP, and a build
 * spends ~15 of them. Setting GITHUB_TOKEN (CI provides one automatically)
 * raises that to 5000 and keeps star counts from silently falling back to 0.
 */
function apiHeaders(): HeadersInit {
  const token = process.env.GITHUB_TOKEN;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface RepoMeta {
  description: string;
  language: string;
  createdAt: string;
  stars: number;
}

// Last successful response per repo, so a rate-limited or offline build keeps
// showing the previous star counts and descriptions instead of blanking them.
// .astro/ is gitignored and rebuilt freely; a missing cache just means one
// unlucky build renders no stars.
const META_CACHE_FILE = "./.astro/github-meta.json";
let metaCache: Record<string, RepoMeta> | null = null;

function readMetaCache(): Record<string, RepoMeta> {
  if (metaCache) return metaCache;
  try {
    metaCache = JSON.parse(readFileSync(META_CACHE_FILE, "utf-8"));
  } catch {
    metaCache = {};
  }
  return metaCache!;
}

function writeMetaCache(repo: string, meta: RepoMeta) {
  const cache = readMetaCache();
  cache[repo] = meta;
  try {
    mkdirSync("./.astro", { recursive: true });
    writeFileSync(META_CACHE_FILE, JSON.stringify(cache, null, 2));
  } catch {
    // A read-only or missing cache dir is not worth failing the build over
  }
}

/** Fetch repo metadata (description, language, created_at, stars) from GitHub API */
export async function fetchRepoMeta(repo: string): Promise<RepoMeta> {
  const fallback = readMetaCache()[repo] ??
    { description: "", language: "", createdAt: "2020-01-01", stars: 0 };
  try {
    const resp = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: apiHeaders(),
    });
    if (!resp.ok) return fallback;
    const data = await resp.json();
    const meta: RepoMeta = {
      description: data.description || "",
      language: (data.language || "").toLowerCase(),
      createdAt: data.created_at || "2020-01-01",
      stars: data.stargazers_count || 0,
    };
    writeMetaCache(repo, meta);
    return meta;
  } catch {
    return fallback;
  }
}

export function githubProfileLoader(options: {
  section: string;
  imageDir: string;
}): Loader {
  return {
    name: `github-profile-loader-${options.section}`,
    async load({ store, logger, parseData, config }) {
      // 1. Fetch profile README
      let readmeText: string;
      try {
        const resp = await fetch(PROFILE_README_URL);
        if (!resp.ok) {
          logger.warn(`Failed to fetch profile README: ${resp.status}`);
          return;
        }
        readmeText = await resp.text();
      } catch (e) {
        logger.warn(`Error fetching profile README: ${e}`);
        return;
      }

      // 2. Parse the requested section
      const entries = parseSection(readmeText, options.section);
      if (entries.length === 0) {
        logger.warn(`No entries found in section "${options.section}"`);
        return;
      }

      logger.info(`Found ${entries.length} entries in "${options.section}"`);

      // 3. Process each entry
      for (const entry of entries) {
        const id = slugify(entry.title);

        // Download thumbnail
        const thumbnail = await downloadImage(
          entry.imgUrl,
          `public/${options.imageDir}`,
          logger,
        );

        // Fetch repo README if it's a github link
        let readmeContent = { body: "", html: "" };
        let repoMeta = { description: "", language: "", createdAt: "2020-01-01", stars: 0 };

        if (entry.repo) {
          [readmeContent, repoMeta] = await Promise.all([
            fetchReadme(entry.repo, logger),
            fetchRepoMeta(entry.repo),
          ]);
        }

        // Use profile title description, fall back to repo description
        const description = entry.description || repoMeta.description || entry.title;

        // Build tags from language + parsed description hints
        const tags: string[] = [];
        if (repoMeta.language) tags.push(repoMeta.language);
        if (entry.description.toLowerCase().includes("game-jam") ||
            entry.description.toLowerCase().includes("game jam")) {
          tags.push("gamejam");
        }

        // Build links. A tile that links to a page of this site (the journal at
        // /chult/) makes the card open that page instead of a detail page.
        const links: Record<string, string> = {};
        let href: string | undefined;
        if (entry.repo) {
          links.github = `https://github.com/${entry.repo}`;
        }
        if (entry.href && !entry.href.includes("github.com")) {
          // Non-github link (e.g. Play Store)
          const url = new URL(entry.href, config.site);
          if (entry.href.includes("play.google.com")) {
            links["play store"] = entry.href;
          } else if (config.site && url.origin === new URL(config.site).origin) {
            href = url.pathname + url.search + url.hash;
          } else {
            links.live = entry.href;
          }
        }
        if (entry.playUrl) {
          links.play = entry.playUrl;
        }

        const fallbackHtml = description
          ? `<p>${description}</p>`
          : "";

        const data = await parseData({
          id,
          data: {
            title: entry.title,
            description,
            date: repoMeta.createdAt,
            tags,
            thumbnail,
            href,
            links,
            stars: repoMeta.stars,
            media: [],
            featured: false,
          },
        });

        store.set({
          id,
          data,
          body: readmeContent.body || description,
          rendered: { html: readmeContent.html || fallbackHtml },
        });
      }
    },
  };
}
