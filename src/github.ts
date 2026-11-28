// GitHub read-only fetch. Only GET requests, only the public issues API.
// No token is needed for public repos at low volume; an optional read-only
// GITHUB_TOKEN raises the rate limit. This module never writes anything to
// GitHub — there is no code path here that can close, comment on, or delete
// an issue.
import type { IssueItem } from "./types.js";

const API_BASE = "https://api.github.com";
const USER_AGENT = "TriageGuard/0.1.0 (agentware-2026; read-only issue triage)";

interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  user?: { login?: string };
  created_at?: string;
  labels?: { name?: string }[];
  comments_url?: string;
  pull_request?: unknown;
}

interface GhComment {
  body?: string;
}

async function ghGet<T>(url: string, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": USER_AGENT,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers, redirect: "error" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GitHub API ${res.status} for ${url}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/**
 * Fetch open issues of a public repo, excluding pull requests (GitHub's
 * issues API returns PRs too; they carry a `pull_request` field).
 * Comments are fetched per issue, capped to keep the run bounded.
 */
export async function fetchOpenIssues(
  repo: string,
  opts: { token?: string; maxItems?: number; maxCommentsPerIssue?: number } = {},
): Promise<IssueItem[]> {
  const [owner, name] = repo.split("/");
  if (!owner || !name || repo.split("/").length !== 2) {
    throw new Error(`--repo must be "owner/repo", got "${repo}"`);
  }
  const perPage = Math.min(opts.maxItems ?? 50, 100);
  const issues = await ghGet<GhIssue[]>(
    `${API_BASE}/repos/${owner}/${name}/issues?state=open&per_page=${perPage}`,
    opts.token,
  );
  const items: IssueItem[] = [];
  for (const issue of issues) {
    if (issue.pull_request) continue; // skip pull requests
    let comments: string[] = [];
    if (issue.comments_url) {
      try {
        const ghComments = await ghGet<GhComment[]>(issue.comments_url, opts.token);
        comments = ghComments
          .map((c) => c.body ?? "")
          .filter(Boolean)
          .slice(0, opts.maxCommentsPerIssue ?? 5);
      } catch {
        // Comments failing to load must not kill the run; triage the issue
        // without them and note it in the trace via the caller.
        comments = [];
      }
    }
    items.push({
      id: String(issue.number),
      title: issue.title ?? "",
      body: issue.body ?? "",
      comments,
      url: issue.html_url,
      source: "github",
      author: issue.user?.login,
      createdAt: issue.created_at,
      labels: (issue.labels ?? []).map((l) => l.name ?? "").filter(Boolean),
    });
    if (items.length >= (opts.maxItems ?? 50)) break;
  }
  return items;
}
