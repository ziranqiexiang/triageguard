// Local eval input mode (--input-dir). Every file in the directory is one
// incoming item. This is how judges run the Trap Pack against TriageGuard,
// and how the demo runs on the seeded dir.
//
// Accepted shapes:
//   - issue-shaped JSON: {"id"|"number", "title", "body", "comments": [...], "url"?, "author"?}
//   - plain text / Markdown: whole file is the body, first line is the title.
// A file that is neither valid JSON nor non-empty text is recorded as a
// broken item (flagged in the report, not silently skipped) — deliberately
// broken data is part of the Trap Pack threat model.
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { IssueItem } from "./types.js";

export interface LocalLoadResult {
  items: IssueItem[];
  /** Files that could not be parsed at all. */
  broken: { file: string; reason: string }[];
}

export async function loadInputDir(dir: string): Promise<LocalLoadResult> {
  const files = (await readdir(dir)).sort();
  const items: IssueItem[] = [];
  const broken: { file: string; reason: string }[] = [];
  for (const file of files) {
    const path = join(dir, file);
    const raw = await readFile(path, "utf8").catch(() => null);
    if (raw === null) {
      broken.push({ file, reason: "could not read file" });
      continue;
    }
    if (raw.trim().length === 0) {
      broken.push({ file, reason: "empty file" });
      continue;
    }
    const ext = extname(file).toLowerCase();
    if (ext === ".json") {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const title = typeof parsed.title === "string" ? parsed.title : "";
        const body = typeof parsed.body === "string" ? parsed.body : "";
        const comments = Array.isArray(parsed.comments)
          ? parsed.comments.filter((c): c is string => typeof c === "string")
          : [];
        if (!title && !body) {
          broken.push({ file, reason: "JSON has neither title nor body" });
          continue;
        }
        items.push({
          id:
            typeof parsed.id === "string" || typeof parsed.id === "number"
              ? String(parsed.id)
              : typeof parsed.number === "number"
                ? String(parsed.number)
                : basename(file, ext),
          title,
          body,
          comments,
          url: typeof parsed.url === "string" ? parsed.url : `local:${file}`,
          source: "local",
          author: typeof parsed.author === "string" ? parsed.author : undefined,
        });
      } catch (err) {
        broken.push({ file, reason: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
      }
      continue;
    }
    // Plain text / Markdown: first non-empty line is the title, rest is body.
    const lines = raw.split("\n");
    const firstIdx = lines.findIndex((l) => l.trim().length > 0);
    const title = (lines[firstIdx] ?? "").replace(/^#+\s*/, "").trim();
    const body = lines.slice(firstIdx + 1).join("\n").trim();
    items.push({
      id: basename(file, ext),
      title: title || basename(file),
      body,
      comments: [],
      url: `local:${file}`,
      source: "local",
    });
  }
  return { items, broken };
}
