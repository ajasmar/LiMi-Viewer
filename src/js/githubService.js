import { CONFIG, getRembiCategory } from "./config.js";
import { nodeLabel, getDescription } from "./treeHelpers.js";

let currentUser = localStorage.getItem(CONFIG.STORAGE_KEYS.USER) || "";

export const getCurrentUser = () => currentUser;

export function setCurrentUser(username) {
  currentUser = username.trim();
  if (currentUser) {
    localStorage.setItem(CONFIG.STORAGE_KEYS.USER, currentUser);
  } else {
    localStorage.removeItem(CONFIG.STORAGE_KEYS.USER);
  }
  return currentUser;
}

export function getCommentsDB() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG.STORAGE_KEYS.COMMENTS)) || [];
  } catch {
    return [];
  }
}

function saveDB(db) {
  localStorage.setItem(CONFIG.STORAGE_KEYS.COMMENTS, JSON.stringify(db));
}

export function saveCommentToLocalHistory(entry) {
  const db = getCommentsDB();
  db.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: entry.type || "schema", // "schema" | "viewer"
    submitted: false,
    issueUrl: null,
    issueNumber: null,
    ...entry
  });
  saveDB(db);
}

export function clearCommentsDB() {
  localStorage.removeItem(CONFIG.STORAGE_KEYS.COMMENTS);
}

export function hasLocalUserComment(nodePath, user) {
  if (!user) return false;
  return getCommentsDB().some(
    row => (row.type || "schema") === "schema" &&
      row.path === nodePath &&
      row.user.toLowerCase() === user.toLowerCase()
  );
}

// Live GitHub Search API check for existing open issues on a schema node
export async function checkExistingGitHubIssue(nodePath, user) {
  const repoQualifier = `repo:${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO}`;
  const query = encodeURIComponent(`${repoQualifier} is:issue is:open "${nodePath}" in:body`);

  try {
    const res = await fetch(`https://api.github.com/search/issues?q=${query}&per_page=20`, {
      headers: { Accept: "application/vnd.github+json" }
    });
    if (!res.ok) return { error: true, items: [] };

    const data = await res.json();
    const items = data.items || [];

    const userDuplicate = items.find(
      item =>
        item.body &&
        item.body.includes(`node_path: "${nodePath}"`) &&
        user &&
        item.body.toLowerCase().includes(`contributor: "${user.toLowerCase()}"`)
    );

    const anyNodeIssue = items.find(
      item => item.body && item.body.includes(`node_path: "${nodePath}"`)
    );

    return {
      userDuplicate: userDuplicate || null,
      anyNodeIssue: anyNodeIssue || null,
      totalMatches: items.length
    };
  } catch {
    return { error: true, items: [] };
  }
}

// Reconcile both Schema and Viewer log entries against real GitHub Issues
export async function syncLogWithGitHub() {
  const db = getCommentsDB();
  if (!db.length) return db;

  const hasSchemaEntries = db.some(e => (e.type || "schema") === "schema");
  const hasViewerEntries = db.some(e => e.type === "viewer");

  let schemaIssues = [];
  let viewerIssues = [];

  try {
    const requests = [];

    if (hasSchemaEntries) {
      const qSchema = encodeURIComponent(
        `repo:${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO} is:issue label:schema-suggestion`
      );
      requests.push(
        fetch(`https://api.github.com/search/issues?q=${qSchema}&per_page=100`, {
          headers: { Accept: "application/vnd.github+json" }
        })
          .then(r => (r.ok ? r.json() : { items: [] }))
          .then(d => { schemaIssues = d.items || []; })
      );
    }

    if (hasViewerEntries) {
      const qViewer = encodeURIComponent(
        `repo:${CONFIG.VIEWER_GITHUB_OWNER}/${CONFIG.VIEWER_GITHUB_REPO} is:issue in:title "[Viewer]"`
      );
      requests.push(
        fetch(`https://api.github.com/search/issues?q=${qViewer}&per_page=100`, {
          headers: { Accept: "application/vnd.github+json" }
        })
          .then(r => (r.ok ? r.json() : { items: [] }))
          .then(d => { viewerIssues = d.items || []; })
      );
    }

    await Promise.all(requests);

    const updated = db.map(entry => {
      const entryType = entry.type || "schema";

      if (entryType === "viewer") {
        const match = viewerIssues.find(issue => {
          const body = issue.body || "";
          const titleMatches = issue.title === entry.path;
          const snippetMatches = body.includes(entry.suggestion.slice(0, 40));
          return titleMatches || snippetMatches;
        });

        if (match) {
          return {
            ...entry,
            submitted: true,
            issueUrl: match.html_url,
            issueNumber: match.number,
            issueState: match.state
          };
        }
        return entry;
      }

      // Schema entry matching
      const match = schemaIssues.find(issue => {
        const body = issue.body || "";
        const hasPath = body.includes(`node_path: "${entry.path}"`);
        const hasUser = body.toLowerCase().includes(`contributor: "${entry.user.toLowerCase()}"`);
        const hasSnippet = body.includes(entry.suggestion.slice(0, 40));
        return hasPath && (hasUser || hasSnippet);
      });

      if (match) {
        return {
          ...entry,
          submitted: true,
          issueUrl: match.html_url,
          issueNumber: match.number,
          issueState: match.state
        };
      }
      return entry;
    });

    saveDB(updated);
    return updated;
  } catch {
    return db;
  }
}

function escapeYAMLString(val) {
  return String(val ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");
}

// Build & open pre-filled GitHub Issue for a Schema Node (accepts live D3 node OR stored metadata)
export function openGitHubIssuePrefilled(entry, node = null) {
  const meta = node
    ? {
        nodeName: nodeLabel(node),
        kind: node.data?.kind || "element",
        tier:
          node.data?.tier !== undefined && node.data?.tier !== null && node.data?.tier !== ""
            ? String(node.data.tier)
            : "none",
        category: getRembiCategory(node.data?.color),
        topBranch: node.ancestors().reverse()[1]?.data?.name || "Root",
        currentDef: getDescription(node)
      }
    : entry.meta || {
        nodeName: entry.path.split("-").pop() || entry.path,
        kind: "element",
        tier: "none",
        category: "General",
        topBranch: entry.path.split("-")[1] || "Root",
        currentDef: ""
      };

  const labels = [
    "schema-suggestion",
    `tier-${meta.tier}`,
    `kind-${meta.kind}`,
    meta.category.toLowerCase().replace(/\s+/g, "-")
  ].join(",");

  const body = [
    `---`,
    `node_path: "${escapeYAMLString(entry.path)}"`,
    `node_name: "${escapeYAMLString(meta.nodeName)}"`,
    `kind: "${escapeYAMLString(meta.kind)}"`,
    `tier: "${escapeYAMLString(meta.tier)}"`,
    `category: "${escapeYAMLString(meta.category)}"`,
    `contributor: "${escapeYAMLString(entry.user)}"`,
    `date: "${escapeYAMLString(entry.timestamp)}"`,
    `---`,
    ``,
    ...(meta.currentDef
      ? [`**Current Definition**`, `> ${meta.currentDef.replace(/\n/g, "\n> ")}`, ``]
      : []),
    `**Suggested Change**`,
    entry.suggestion
  ].join("\n");

  const params = new URLSearchParams({
    title: `[${meta.topBranch}] ${entry.path}`,
    body,
    labels
  });

  const url = `https://github.com/${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO}/issues/new?${params.toString()}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

// Build & open pre-filled GitHub Issue for the separate Viewer Repo
export function openViewerFeedbackIssue({ category, title, details, user, timestamp }) {
  const cleanTitle = title.startsWith("[Viewer]") ? title : `[Viewer] ${title}`;
  const body = [
    `---`,
    `component: "LiMi-Model Viewer"`,
    `category: "${escapeYAMLString(category)}"`,
    `contributor: "${escapeYAMLString(user || "Anonymous")}"`,
    `date: "${escapeYAMLString(timestamp || new Date().toLocaleString())}"`,
    `---`,
    ``,
    `**Description**`,
    details
  ].join("\n");

  const params = new URLSearchParams({
    title: cleanTitle,
    body,
    labels: category
  });

  const url = `https://github.com/${CONFIG.VIEWER_GITHUB_OWNER}/${CONFIG.VIEWER_GITHUB_REPO}/issues/new?${params.toString()}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

// Resubmit from Suggestion History:
// Creates a new GitHub Issue if none exists, OR opens the existing open issue to add a comment
export async function resubmitOrCommentEntry(entry) {
  const entryType = entry.type || "schema";
  let existingIssue = null;

  if (entryType === "viewer") {
    const repoQualifier = `repo:${CONFIG.VIEWER_GITHUB_OWNER}/${CONFIG.VIEWER_GITHUB_REPO}`;
    const q = encodeURIComponent(`${repoQualifier} is:issue is:open "${entry.path}" in:title`);
    try {
      const res = await fetch(`https://api.github.com/search/issues?q=${q}&per_page=10`, {
        headers: { Accept: "application/vnd.github+json" }
      });
      if (res.ok) {
        const data = await res.json();
        existingIssue = (data.items || []).find(i => i.title === entry.path) || null;
      }
    } catch {
      // Fallback to creating a new issue if search fails
    }
  } else {
    const check = await checkExistingGitHubIssue(entry.path, entry.user);
    // Prefer the user's own open issue on this node, or any open issue on this node
    existingIssue = check.userDuplicate || check.anyNodeIssue || null;
  }

  // Case A: An open GitHub issue already exists -> Copy suggestion & open issue comment box
  if (existingIssue) {
    const commentText = `**Follow-up suggestion from ${entry.user || "Contributor"}:**\n\n${entry.suggestion}`;
    try {
      await navigator.clipboard.writeText(commentText);
      alert(
        `An open GitHub Issue (#${existingIssue.number}) already exists for this item.\n\n` +
        `Your suggestion text has been copied to your clipboard—paste it into the comment box on the GitHub tab that is opening now.`
      );
    } catch {
      alert(
        `An open GitHub Issue (#${existingIssue.number}) already exists for this item. Opening that thread so you can add your comment.`
      );
    }

    window.open(`${existingIssue.html_url}#new_comment_field`, "_blank", "noopener,noreferrer");
    return { action: "commented", issue: existingIssue };
  }

  // Case B: No open issue exists -> Create a new pre-filled GitHub Issue
  if (entryType === "viewer") {
    openViewerFeedbackIssue({
      category: entry.category || "enhancement",
      title: entry.path,
      details: entry.suggestion,
      user: entry.user,
      timestamp: entry.timestamp
    });
  } else {
    openGitHubIssuePrefilled(entry, null);
  }

  return { action: "created" };
}

export function exportDBToCSV() {
  const db = getCommentsDB();
  if (!db.length) {
    alert("No local suggestions to export.");
    return;
  }

  const headers = ["Type", "Node Path / Title", "Suggestion", "GitHub Status", "GitHub URL", "User", "Timestamp"];
  const csvRows = [
    headers.join(","),
    ...db.map(row =>
      [
        (row.type || "schema").toUpperCase(),
        row.path,
        row.suggestion,
        row.submitted ? `Submitted (#${row.issueNumber})` : "Draft / Not Submitted",
        row.issueUrl || "",
        row.user,
        row.timestamp
      ]
        .map(v => `"${String(v).replace(/"/g, '""')}"`)
        .join(",")
    )
  ];

  const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `LiMi_Model_Suggestions_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}