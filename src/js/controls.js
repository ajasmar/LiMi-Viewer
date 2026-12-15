import { CONFIG, getRembiCategory } from "./config.js";

import {
  childAccessor,
  nodeLabel,
  getDescription,
  uniqueKey,
  dashPath,
  escapeHTML,
  collapseSubtree,
  expandSubtree
} from "./treeHelpers.js";

import {
  getCurrentUser,
  getCurrentUserProfile,
  setCurrentUser,
  getCommentsDB,
  saveCommentToLocalHistory,
  clearCommentsDB,
  hasLocalUserComment,
  checkExistingGitHubIssue,
  syncLogWithGitHub,
  openGitHubIssuePrefilled,
  openViewerFeedbackIssue,
  resubmitOrCommentEntry,
  exportDBToCSV
} from "./githubService.js";

export function initControls({ getRoot, setRoot, update, centerNode, getTierFilter, setTierFilter }) {
  let searchResults = [];
  let currentSearchIndex = 0;
  let lastSearchTerm = "";
  let activeCommentNode = null;

  function updateCommentCount() {
    const el = document.getElementById("comment-count");
    if (el) el.textContent = getCommentsDB().length;
  }

  function refreshNodeCommentIcons() {
    const user = getCurrentUser();
    d3.selectAll("g.node").select("text.comment-btn")
      .text(d => (user && hasLocalUserComment(dashPath(d), user) ? "| ✓" : "| C"))
      .attr("fill", d => {
        if (!user) return "#888";
        return hasLocalUserComment(dashPath(d), user) ? "#15803d" : "#000";
      });
  }

  function syncAuthUI() {
    const user = getCurrentUser();
    document.getElementById("logged-out-view").style.display = user ? "none" : "flex";
    document.getElementById("logged-in-view").style.display = user ? "flex" : "none";
    document.getElementById("current-user-label").textContent = user;
    refreshNodeCommentIcons();
  }

  // --- Node Comment Modal + Live GitHub Duplicate Check ---
async function openCommentModal(d) {
    activeCommentNode = d;
    const path = dashPath(d);
    const user = getCurrentUser();

    document.getElementById("comment-node-path").textContent = path;
    document.getElementById("comment-author-display").textContent = user;
    document.getElementById("comment-brief-title").value = "";
    document.getElementById("comment-textarea").value = "";
    document.querySelectorAll('#comment-tag-options input[type="checkbox"]').forEach(cb => {
      cb.checked = false;
    });

    const banner = document.getElementById("duplicate-check-banner");
    banner.className = "dup-banner";
    banner.style.display = "block";
    banner.textContent = "Checking GitHub for existing suggestions on this node...";

    document.getElementById("comment-modal").classList.add("active");
    document.getElementById("comment-brief-title").focus();

    const checkResult = await checkExistingGitHubIssue(path, user);

    if (!activeCommentNode || dashPath(activeCommentNode) !== path) return;

    if (checkResult.userDuplicate) {
      banner.className = "dup-banner danger";
      banner.innerHTML = `
        <strong>Duplicate Warning:</strong> You already have an open suggestion for this node
        (<a href="${checkResult.userDuplicate.html_url}" target="_blank" rel="noopener noreferrer">Issue #${checkResult.userDuplicate.number}</a>).
        Please add follow-up comments directly on that GitHub thread instead of opening a duplicate.
      `;
    } else if (checkResult.anyNodeIssue) {
      banner.className = "dup-banner";
      banner.innerHTML = `
        <strong>Existing Discussion:</strong> Another contributor already opened
        <a href="${checkResult.anyNodeIssue.html_url}" target="_blank" rel="noopener noreferrer">Issue #${checkResult.anyNodeIssue.number}</a>
        for this node. You may want to review or comment there first.
      `;
    } else if (hasLocalUserComment(path, user)) {
      banner.className = "dup-banner";
      banner.textContent = "Note: You previously started a suggestion for this node in this browser.";
    } else {
      banner.style.display = "none";
    }
  }

  function closeCommentModal() {
    activeCommentNode = null;
    document.getElementById("comment-modal").classList.remove("active");
  }

  // --- Suggestions Log Table Rendering (Schema + Viewer Suggestions) ---
  function renderDBTable(rows) {
    const tbody = document.getElementById("db-table-body");
    const list = rows || getCommentsDB();

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#666; padding:16px;">No suggestions logged from this browser yet. <a href="https://github.com/${CONFIG.SCHEMA_GITHUB_OWNER}/${CONFIG.SCHEMA_GITHUB_REPO}/issues" target="_blank" rel="noopener noreferrer">View all Schema Issues</a></td></tr>`;
      return;
    }

    tbody.innerHTML = list.map((row, idx) => {
      const isViewer = row.type === "viewer";
      const typeTag = isViewer
        ? `<span style="display:inline-block; background:#eef2ff; color:#3730a3; border:1px solid #c7d2fe; font-size:0.75em; padding:1px 5px; border-radius:4px; margin-bottom:4px;">Viewer UI</span><br/>`
        : `<span style="display:inline-block; background:#f0fdf4; color:#166534; border:1px solid #bbf7d0; font-size:0.75em; padding:1px 5px; border-radius:4px; margin-bottom:4px;">Schema</span><br/>`;

      const statusBadge = row.submitted && row.issueUrl
        ? `<a class="status-pill status-submitted" href="${row.issueUrl}" target="_blank" rel="noopener noreferrer">Submitted (#${row.issueNumber})</a>`
        : `<span class="status-pill status-pending" title="Opened pre-filled link, not yet found as a created GitHub Issue">Draft / Not Submitted</span>`;

      const btnLabel = row.submitted ? "Add Comment" : "Resubmit";

      return `
        <tr>
          <td style="font-family: monospace; font-size: 0.85em; word-break: break-word;">
            ${typeTag}${escapeHTML(row.path)}
          </td>
          <td>${escapeHTML(row.suggestion).replace(/\n/g, "<br/>")}</td>
          <td>${statusBadge}</td>
          <td style="font-size: 0.85em; color: #444;">
            <strong>${escapeHTML(row.user || "Anonymous")}</strong><br/>
            <span>${escapeHTML(row.timestamp)}</span>
          </td>
          <td>
            <button class="resubmit-row-btn" data-index="${idx}" style="font-size: 0.82em; white-space: nowrap;">
              ${btnLabel}
            </button>
          </td>
        </tr>
      `;
    }).join("");

    // Wire up Resubmit / Add Comment buttons for each row
    tbody.querySelectorAll(".resubmit-row-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-index"));
        const currentList = getCommentsDB();
        const entry = currentList[idx];
        if (!entry) return;

        btn.disabled = true;
        btn.textContent = "Checking...";
        try {
          await resubmitOrCommentEntry(entry);
        } finally {
          btn.disabled = false;
          btn.textContent = entry.submitted ? "Add Comment" : "Resubmit";
        }
      });
    });
  }

  async function openAndSyncDBModal() {
    document.getElementById("db-modal").classList.add("active");
    renderDBTable();
    const synced = await syncLogWithGitHub();
    renderDBTable(synced);
    refreshNodeCommentIcons();
  }

  // --- Search Logic ---
  function clearHighlights() {
    const root = getRoot();
    if (root) {
      root.each(d => {
        d.isSearchMatch = false;
        d.isTierMatch = getTierFilter() === "all" || d.isTierMatch;
      });
    }
    d3.selectAll("g.node rect").attr("stroke", "#333").attr("stroke-width", 1);
  }

  function focusOnResult(index) {
    if (!searchResults.length) return;
    const targetNode = searchResults[index];
    centerNode(targetNode);
    d3.select("#search-status").text(`${index + 1} of ${searchResults.length}`);

    d3.selectAll("g.node")
      .filter(d => uniqueKey(d) === uniqueKey(targetNode))
      .select("rect")
      .transition().duration(200).attr("stroke", "#ff8800").attr("stroke-width", 5)
      .transition().duration(800).attr("stroke", "red").attr("stroke-width", 3);
  }

  function resetTree() {
    lastSearchTerm = "";
    searchResults = [];
    currentSearchIndex = 0;
    d3.select("#search-input").property("value", "");
    d3.select("#search-status").text("");
    clearHighlights();

    const currentRoot = getRoot();
    if (currentRoot?.data) {
      const fresh = d3.hierarchy(currentRoot.data, childAccessor);
      fresh.x0 = 0;
      fresh.y0 = 0;
      fresh.each(d => {
        d._rawChildren = d.children ? [...d.children] : [];
        d.isTierMatch = true;
        d.isSearchMatch = false;
      });
      if (fresh.children) fresh.children.forEach(collapseSubtree);
      setRoot(fresh);
      update(fresh);
      centerNode(fresh);
    }
  }

  function searchNode(term) {
    const root = getRoot();
    if (!root) return;
    const query = (term || "").toLowerCase().trim();
    if (!query) return resetTree();

    if (query === lastSearchTerm && searchResults.length > 0) {
      currentSearchIndex = (currentSearchIndex + 1) % searchResults.length;
      return focusOnResult(currentSearchIndex);
    }

    lastSearchTerm = query;
    searchResults = [];
    currentSearchIndex = 0;

    function filterTree(node) {
      const isMatch = nodeLabel(node).toLowerCase().includes(query);
      if (isMatch) searchResults.push(node);

      const allChildren = [...(node.children || []), ...(node._children || [])];
      if (!allChildren.length) return isMatch;

      const visible = [];
      const hidden = [];
      allChildren.forEach(c => (filterTree(c) ? visible : hidden).push(c));

      node.children = visible.length ? visible : null;
      node._children = hidden.length ? hidden : null;
      return isMatch || visible.length > 0;
    }

    filterTree(root);

    if (searchResults.length > 0) {
      const matchKeys = new Set(searchResults.map(uniqueKey));
      root.each(d => { d.isSearchMatch = matchKeys.has(uniqueKey(d)); });
      update(root);
      setTimeout(() => focusOnResult(0), 300);
    } else {
      clearHighlights();
      d3.select("#search-status").text("No matches found.");
      collapseSubtree(root);
      update(root);
      centerNode(root);
    }
  }

  function handleSearchNodeClick(d) {
    if (!searchResults.length) return false;
    const targetKey = uniqueKey(d);
    const currentRoot = getRoot();

    const fresh = d3.hierarchy(currentRoot.data, childAccessor);
    fresh.x0 = 0;
    fresh.y0 = 0;
    fresh.each(n => {
      n._rawChildren = n.children ? [...n.children] : [];
      n.isTierMatch = true;
      n.isSearchMatch = false;
    });

    let targetNode = null;
    fresh.each(n => { if (uniqueKey(n) === targetKey) targetNode = n; });

    if (fresh.children) fresh.children.forEach(collapseSubtree);

    if (targetNode) {
      const ancestors = targetNode.ancestors().reverse();
      for (let i = 0; i < ancestors.length - 1; i++) {
        const a = ancestors[i];
        const next = ancestors[i + 1];
        const all = [...(a.children || []), ...(a._children || [])];
        a.children = [next];
        a._children = all.length > 1 ? all.filter(c => c !== next) : null;
      }
      if (targetNode._children) {
        targetNode.children = targetNode._children;
        targetNode._children = null;
      }
    }

    lastSearchTerm = "";
    searchResults = [];
    currentSearchIndex = 0;
    d3.select("#search-input").property("value", "");
    d3.select("#search-status").text("");

    setRoot(fresh);
    update(targetNode || fresh);
    centerNode(targetNode || fresh);
    return true;
  }

  // --- Tier Filter Logic ---
  function applyTierFilter() {
    const root = getRoot();
    if (!root) return;

    const selected = document.querySelector('input[name="tier-option"]:checked');
    const filter = selected ? selected.value : "all";
    setTierFilter(filter);

    const tierResults = [];

    function evaluateNode(node) {
      const t = node.data?.tier;
      if (filter === "all") node.isTierMatch = true;
      else if (filter === "none") node.isTierMatch = t === undefined || t === null || t === "";
      else node.isTierMatch = t !== undefined && t !== null && String(t) === String(filter);

      const allChildren = node._rawChildren || [...(node.children || []), ...(node._children || [])];
      let hasDescendantMatch = false;

      allChildren.forEach(child => {
        if (evaluateNode(child)) hasDescendantMatch = true;
      });

      if (node.isTierMatch) tierResults.push(node);

      if (filter !== "all" && allChildren.length > 0) {
        node.children = hasDescendantMatch ? allChildren : null;
        node._children = hasDescendantMatch ? null : allChildren;
      }

      return node.isTierMatch || hasDescendantMatch;
    }

    evaluateNode(root);
    update(root);
    centerNode(filter !== "all" && tierResults.length > 0 ? tierResults[0] : root);
  }

  // --- Event Listeners ---
function handleLoginSubmit() {
    const firstInput = document.getElementById("first-name-input");
    const lastInput = document.getElementById("last-name-input");
    const orcidInput = document.getElementById("orcid-input");

    try {
      setCurrentUser({
        firstName: firstInput.value,
        lastName: lastInput.value,
        orcid: orcidInput.value
      });
      firstInput.value = "";
      lastInput.value = "";
      orcidInput.value = "";
      syncAuthUI();
    } catch (err) {
      alert(err.message);
      if (!firstInput.value.trim()) firstInput.focus();
      else if (!lastInput.value.trim()) lastInput.focus();
      else orcidInput.focus();
    }
  }

  document.getElementById("login-btn").addEventListener("click", handleLoginSubmit);

  ["first-name-input", "last-name-input", "orcid-input"].forEach(id => {
    document.getElementById(id).addEventListener("keypress", e => {
      if (e.key === "Enter") handleLoginSubmit();
    });
  });

  document.getElementById("logout-btn").addEventListener("click", () => {
    setCurrentUser(null);
    syncAuthUI();
  });

  // Schema Node Comment Modal
  document.getElementById("close-comment-modal").addEventListener("click", closeCommentModal);
  document.getElementById("cancel-comment-btn").addEventListener("click", closeCommentModal);
  document.getElementById("submit-comment-btn").addEventListener("click", () => {
    const user = getCurrentUser();
    const userProfile = getCurrentUserProfile();
    if (!activeCommentNode || !user) return;

    const briefTitle = document.getElementById("comment-brief-title").value.trim(); // Optional
    const suggestion = document.getElementById("comment-textarea").value.trim();

    if (!suggestion) return alert("Please enter your suggestion details before submitting.");

    const selectedTags = Array.from(
      document.querySelectorAll('#comment-tag-options input[type="checkbox"]:checked')
    ).map(cb => cb.value);

    const rawTier = activeCommentNode.data?.tier;
    const tierStr =
      rawTier !== undefined && rawTier !== null && rawTier !== "" ? String(rawTier) : "";

    const entry = {
      type: "schema",
      path: dashPath(activeCommentNode),
      briefTitle,
      tags: selectedTags,
      suggestion,
      user,
      userProfile,
      timestamp: new Date().toLocaleString(),
      meta: {
        nodeName: nodeLabel(activeCommentNode),
        kind: activeCommentNode.data?.kind || "element",
        tier: tierStr,
        category: getRembiCategory(activeCommentNode.data?.color),
        currentDef: getDescription(activeCommentNode)
      }
    };

    saveCommentToLocalHistory(entry);
    updateCommentCount();
    refreshNodeCommentIcons();
    openGitHubIssuePrefilled(entry, activeCommentNode);
    closeCommentModal();
  });

  // Standalone Viewer Suggestion Modal -> Also saved to Suggestions Log!
  const viewerModal = document.getElementById("viewer-feedback-modal");
  document.getElementById("viewer-feedback-btn").addEventListener("click", () => {
    document.getElementById("viewer-feedback-title").value = "";
    document.getElementById("viewer-feedback-body").value = "";
    viewerModal.classList.add("active");
    document.getElementById("viewer-feedback-title").focus();
  });

  document.getElementById("close-viewer-modal").addEventListener("click", () => viewerModal.classList.remove("active"));
  document.getElementById("cancel-viewer-btn").addEventListener("click", () => viewerModal.classList.remove("active"));
  document.getElementById("submit-viewer-btn").addEventListener("click", () => {
    const rawTitle = document.getElementById("viewer-feedback-title").value.trim();
    const details = document.getElementById("viewer-feedback-body").value.trim();
    const category = document.getElementById("viewer-feedback-type").value;

    if (!rawTitle || !details) {
      return alert("Please provide both a summary title and details for your viewer suggestion.");
    }

    const formattedTitle = `[${category}] ${rawTitle}`;
    const user = getCurrentUser() || "Anonymous";
    const userProfile = getCurrentUserProfile();
    const timestamp = new Date().toLocaleString();

    saveCommentToLocalHistory({
      type: "viewer",
      path: formattedTitle,
      suggestion: details,
      category,
      user,
      userProfile,
      timestamp
    });
    updateCommentCount();

    openViewerFeedbackIssue({
      category,
      title: formattedTitle,
      details,
      userProfile,
      user,
      timestamp
    });
    viewerModal.classList.remove("active");
  });

  // Suggestions Log Modal
  document.getElementById("view-db-btn").addEventListener("click", openAndSyncDBModal);
  document.getElementById("refresh-status-btn").addEventListener("click", async () => {
    const btn = document.getElementById("refresh-status-btn");
    btn.disabled = true;
    btn.textContent = "Checking...";
    const synced = await syncLogWithGitHub();
    renderDBTable(synced);
    btn.disabled = false;
    btn.textContent = "Refresh GitHub Status";
  });

  document.getElementById("close-db-modal").addEventListener("click", () => {
    document.getElementById("db-modal").classList.remove("active");
  });

  document.getElementById("export-csv-btn").addEventListener("click", exportDBToCSV);

  document.getElementById("clear-db-btn").addEventListener("click", () => {
    if (confirm("Are you sure you want to clear your local browser suggestion history?")) {
      clearCommentsDB();
      updateCommentCount();
      refreshNodeCommentIcons();
      renderDBTable();
    }
  });

  // Tree Search, Tier & Expand/Collapse Controls
  d3.select("#search-btn").on("click", () => searchNode(d3.select("#search-input").property("value")));
  d3.select("#search-input").on("keypress", e => { if (e.key === "Enter") searchNode(e.target.value); });
  d3.select("#search-input").on("input", function () { if (!this.value.trim()) resetTree(); });
  d3.select("#clear-btn").on("click", resetTree);

  d3.select("#display-tier-btn").on("click", applyTierFilter);
  d3.selectAll('input[name="tier-option"]').on("change", applyTierFilter);

  d3.select("#expand-all-btn").on("click", () => {
    const root = getRoot();
    if (!root) return;
    expandSubtree(root);
    update(root);
    centerNode(root);
  });

  d3.select("#collapse-all-btn").on("click", () => {
    const root = getRoot();
    if (!root) return;
    if (root.children) root.children.forEach(collapseSubtree);
    update(root);
    centerNode(root);
  });

  syncAuthUI();
  updateCommentCount();

  return { openCommentModal, handleSearchNodeClick, applyTierFilter };
}