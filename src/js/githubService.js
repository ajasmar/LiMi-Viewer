import { CONFIG, getRembiCategory } from "./config.js";
import { nodeLabel, getDescription } from "./treeHelpers.js";

function loadStoredUser() {
  const raw = localStorage.getItem(CONFIG.STORAGE_KEYS.USER);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.firstName) {
      return parsed;
    }
  } catch {
    // Legacy plain-string fallback
  }
  const match = raw.match(/^(.*?)\s*(?:\(([\dX-]+)\))?$/i);
  const fullName = (match?.[1] || raw).trim();
  const parts = fullName.split(/\s+/);
  return {
    firstName: parts[0] || "",
    lastName: parts.slice(1).join(" ") || parts[0] || "",
    fullName,
    orcid: (match?.[2] || "").toUpperCase()
  };
}

let currentUserObj = loadStoredUser();

// Returns display string for UI badges (e.g., "Jane Doe (0000-0002-1825-0097)" or "Jane Doe")
export const getCurrentUser = () => {
  if (!currentUserObj) return "";
  return currentUserObj.orcid
    ? `${currentUserObj.fullName} (${currentUserObj.orcid})`
    : currentUserObj.fullName;
};

// Returns structured user object { firstName, lastName, fullName, orcid }
export const getCurrentUserProfile = () => currentUserObj;

export function isValidORCID(orcid) {
  const clean = orcid.replace(/\s+/g, "").toUpperCase();
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(clean)) return false;

  const digits = clean.replace(/-/g, "");
  let total = 0;
  for (let i = 0; i < 15; i++) {
    total = (total + parseInt(digits[i], 10)) * 2;
  }
  const remainder = total % 11;
  const result = (12 - remainder) % 11;
  const checkDigit = result === 10 ? "X" : String(result);
  return checkDigit === digits[15];
}

export function setCurrentUser(profile) {
  if (!profile) {
    currentUserObj = null;
    localStorage.removeItem(CONFIG.STORAGE_KEYS.USER);
    return "";
  }

  const firstName = (profile.firstName || "").trim();
  const lastName = (profile.lastName || "").trim();
  const orcid = (profile.orcid || "").trim().toUpperCase();

  if (!firstName || !lastName) {
    throw new Error("Both First Name and Last Name are required.");
  }

  if (orcid && !isValidORCID(orcid)) {
    throw new Error("Invalid ORCID format or checksum. Use 0000-0000-0000-0000 or leave blank.");
  }

  currentUserObj = {
    firstName,
    lastName,
    fullName: `${firstName} ${lastName}`,
    orcid
  };

  localStorage.setItem(CONFIG.STORAGE_KEYS.USER, JSON.stringify(currentUserObj));
  return getCurrentUser();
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
    type: entry.type || "schema",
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
    row =>
      (row.type || "schema") === "schema" &&
      row.path === nodePath &&
      row.user.toLowerCase() === user.toLowerCase()
  );
}

function extractContributorName(entry) {
  if (entry.userProfile?.fullName) return entry.userProfile.fullName;
  return String(entry.user || "").replace(/\s*\([\dX-]+\)\s*$/i, "").trim();
}

function extractContributorLastName(entry) {
  if (entry.userProfile?.lastName) return entry.userProfile.lastName;
  const full = extractContributorName(entry);
  const parts = full.split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(" ") : (parts[0] || "Contributor");
}

function extractContributorORCID(entry) {
  if (entry.userProfile && entry.userProfile.orcid !== undefined) {
    return entry.userProfile.orcid;
  }
  const match = String(entry.user || "").match(/\(([\dX-]+)\)/i);
  return match ? match[1].toUpperCase() : "";
}

// Live GitHub Search API check for existing open issues on a schema node
export async function checkExistingGitHubIssue(nodePath, userDisplay) {
  const repoQualifier = `repo:${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO}`;
  const query = encodeURIComponent(`${repoQualifier} is:issue is:open "${nodePath}" in:body`);
  const contributorName = String(userDisplay || "").replace(/\s*\([\dX-]+\)\s*$/i, "").trim().toLowerCase();

  try {
    const res = await fetch(`https://api.github.com/search/issues?q=${query}&per_page=20`, {
      headers: { Accept: "application/vnd.github+json" }
    });
    if (!res.ok) return { error: true, items: [] };

    const data = await res.json();
    const items = data.items || [];

    const userDuplicate = items.find(item => {
      const body = (item.body || "").toLowerCase();
      const hasPath = item.body && item.body.includes(`node_path: "${nodePath}"`);
      const hasUser =
        contributorName &&
        (body.includes(`contributor_name: "${contributorName}"`) ||
          body.includes(`contributor: "${userDisplay.toLowerCase()}"`));
      return hasPath && hasUser;
    });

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
        `repo:${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO} is:issue "node_path:" in:body`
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
        `repo:${CONFIG.VIEWER_GITHUB_OWNER}/${CONFIG.VIEWER_GITHUB_REPO} is:issue "component: \\"LiMi-Model Viewer\\"" in:body`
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
          return issue.title === entry.path || body.includes(entry.suggestion.slice(0, 40));
        });
        return match
          ? { ...entry, submitted: true, issueUrl: match.html_url, issueNumber: match.number, issueState: match.state }
          : entry;
      }

      const contributorName = extractContributorName(entry).toLowerCase();
      const match = schemaIssues.find(issue => {
        const body = issue.body || "";
        const bodyLower = body.toLowerCase();
        const hasPath = body.includes(`node_path: "${entry.path}"`);
        const hasUser =
          bodyLower.includes(`contributor_name: "${contributorName}"`) ||
          bodyLower.includes(`contributor: "${entry.user.toLowerCase()}"`);
        const hasSnippet = body.includes(entry.suggestion.slice(0, 40));
        return hasPath && (hasUser || hasSnippet);
      });

      return match
        ? { ...entry, submitted: true, issueUrl: match.html_url, issueNumber: match.number, issueState: match.state }
        : entry;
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

// Build & open pre-filled GitHub Issue for a Schema Node
export function openGitHubIssuePrefilled(entry, node = null) {
  const meta = node
    ? {
        nodeName: nodeLabel(node),
        kind: node.data?.kind || "element",
        tier:
          node.data?.tier !== undefined && node.data?.tier !== null && node.data?.tier !== ""
            ? String(node.data.tier)
            : "",
        category: getRembiCategory(node.data?.color),
        currentDef: getDescription(node)
      }
    : entry.meta || {
        nodeName: entry.path.split("-").pop() || entry.path,
        kind: "element",
        tier: "",
        category: "General",
        currentDef: ""
      };

  const labelSet = new Set(["schema-suggestion"]);
  if (["1", "2", "3"].includes(String(meta.tier))) {
    labelSet.add(`tier-${meta.tier}`);
  }
  if (Array.isArray(entry.tags)) {
    entry.tags.forEach(tag => {
      if (tag) labelSet.add(tag);
    });
  }

  const labels = Array.from(labelSet).join(",");
  const lastName = extractContributorLastName(entry);
  const fullName = extractContributorName(entry);
  const orcid = extractContributorORCID(entry);
  const briefTitle = (entry.briefTitle || "").trim();

  // Title format: "LastName -- [NodeName]" or "LastName -- [NodeName] Brief title"
  const issueTitle = briefTitle
    ? `${lastName} -- [${meta.nodeName}] ${briefTitle}`
    : `${lastName} -- [${meta.nodeName}]`;

  const body = [
    `---`,
    `Node Path: "${escapeYAMLString(entry.path)}"`,
    `Node Name: "${escapeYAMLString(meta.nodeName)}"`,
    `Node Kind: "${escapeYAMLString(meta.kind)}"`,
    `Node Tier: "${escapeYAMLString(meta.tier || "none")}"`,
    `REMBI Category: "${escapeYAMLString(meta.category)}"`,
    `Suggestion category: "${escapeYAMLString(Array.from(labelSet).join(", "))}"`,
    `Contributor Name: "${escapeYAMLString(fullName)}"`,
    `ORCID: "${escapeYAMLString(orcid)}"`,
    `Date: "${escapeYAMLString(entry.timestamp)}"`,
    `---`,
    ``,
    ...(meta.currentDef
      ? [`**Current Definition**`, `> ${meta.currentDef.replace(/\n/g, "\n> ")}`, ``]
      : []),
    `**Suggested Change**`,
    entry.suggestion
  ].join("\n");

  const params = new URLSearchParams({
    title: issueTitle,
    body,
    labels
  });

  const url = `https://github.com/${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO}/issues/new?${params.toString()}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

// Build & open pre-filled GitHub Issue for the separate Viewer Repo
export function openViewerFeedbackIssue({ category, title, details, userProfile, user, timestamp }) {
  const cat = (category || "enhancement").trim();
  const rawTitle = title.trim();
  const formattedTitle = rawTitle.startsWith(`[${cat}]`) ? rawTitle : `[${cat}] ${rawTitle}`;

  const fullName =
    userProfile?.fullName ||
    String(user || "Anonymous").replace(/\s*\([\dX-]+\)\s*$/i, "").trim();
  const orcid = userProfile?.orcid || "";

  const body = [
    `---`,
    `Component: "LiMi-Model Viewer"`,
    `Submission Category: "${escapeYAMLString(cat)}"`,
    `Contributor Name: "${escapeYAMLString(fullName)}"`,
    `ORCID: "${escapeYAMLString(orcid)}"`,
    `Date: "${escapeYAMLString(timestamp || new Date().toLocaleString())}"`,
    `---`,
    ``,
    `**Description**`,
    details
  ].join("\n");

  const params = new URLSearchParams({
    title: formattedTitle,
    body,
    labels: cat
  });

  const url = `https://github.com/${CONFIG.VIEWER_GITHUB_OWNER}/${CONFIG.VIEWER_GITHUB_REPO}/issues/new?${params.toString()}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

// Resubmit from Suggestion History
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
    existingIssue = check.userDuplicate || check.anyNodeIssue || null;
  }

  if (existingIssue) {
    const commentText = `**Follow-up suggestion from ${extractContributorName(entry) || "Contributor"}:**\n\n${entry.suggestion}`;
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

  if (entryType === "viewer") {
    openViewerFeedbackIssue({
      category: entry.category || "enhancement",
      title: entry.path,
      details: entry.suggestion,
      userProfile: entry.userProfile,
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

  const headers = ["Type", "Node Path / Title", "Brief Title", "Tags", "Suggestion", "GitHub Status", "GitHub URL", "Contributor", "ORCID", "Timestamp"];
  const csvRows = [
    headers.join(","),
    ...db.map(row =>
      [
        (row.type || "schema").toUpperCase(),
        row.path,
        row.briefTitle || "",
        Array.isArray(row.tags) ? row.tags.join("; ") : "",
        row.suggestion,
        row.submitted ? `Submitted (#${row.issueNumber})` : "Draft / Not Submitted",
        row.issueUrl || "",
        extractContributorName(row),
        extractContributorORCID(row),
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