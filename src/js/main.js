import { CONFIG } from "./config.js";
import {
  childAccessor,
  uniqueKey,
  dashPath,
  nodeLabel,
  nodeFill,
  getDescription,
  escapeHTML,
  pathCubic,
  collapseSubtree
} from "./treeHelpers.js";
import { getCurrentUser, hasLocalUserComment } from "./githubService.js";
import { initControls } from "./controls.js";

const { MARGIN, VERTICAL_SPACING, HORIZONTAL_SPACING, DEFAULT_WH } = CONFIG.LAYOUT;

let root = null;
let currentTierFilter = "all";
const nodeDims = new Map();

const svg = d3.select("#chart").attr("width", "100%").attr("height", 800);
const svgNode = svg.node();
let width = svgNode?.getBoundingClientRect().width || 1200;
let height = svgNode?.getBoundingClientRect().height || 800;

const zoomLayer = svg.append("g").attr("class", "zoom-layer");
const container = zoomLayer.append("g").attr("transform", `translate(${MARGIN.left},${MARGIN.top})`);

const infoGroup = svg.append("g").attr("class", "info-panel");
const infoRect = infoGroup.append("rect").attr("fill", "#f9f9f9").attr("stroke", "#ccc").attr("rx", 8).attr("ry", 8);
const infoFO = infoGroup.append("foreignObject");

infoFO.append("xhtml:div")
  .attr("id", "info-box")
  .style("font-family", "sans-serif")
  .style("font-size", "12px")
  .style("line-height", "1.3")
  .style("color", "#000")
  .style("height", "100%")
  .style("box-sizing", "border-box")
  .style("display", "flex")
  .style("flex-direction", "column")
  .style("overflow", "hidden")
  .html('<div style="color:#666; padding: 4px;">Click a node\'s "| i" to see details, or "| C" to suggest a GitHub Issue.</div>');

function handleResize() {
  const bbox = svgNode.getBoundingClientRect();
  width = bbox.width || 1200;
  height = bbox.height || 800;

  const panelW = width - MARGIN.left - MARGIN.right;
  const panelH = MARGIN.bottom - 20;
  const panelY = height - MARGIN.bottom;

  infoRect.attr("x", MARGIN.left).attr("y", panelY).attr("width", panelW).attr("height", panelH);
  infoFO.attr("x", MARGIN.left + 8).attr("y", panelY + 8)
    .attr("width", Math.max(0, panelW - 16))
    .attr("height", Math.max(0, panelH - 16));
}

handleResize();
d3.select(window).on("resize", handleResize);

const zoom = d3.zoom().scaleExtent([0.5, 2]).on("zoom", ({ transform }) => zoomLayer.attr("transform", transform));
svg.call(zoom).on("dblclick.zoom", null);

svg.select("defs").remove();
svg.append("defs").append("marker")
  .attr("id", "arrow-subst")
  .attr("viewBox", "0 -5 10 10")
  .attr("refX", 0).attr("refY", 0)
  .attr("markerUnits", "strokeWidth")
  .attr("markerWidth", 6).attr("markerHeight", 6)
  .attr("orient", "auto")
  .append("path").attr("d", "M10,-5L0,0L10,5").attr("fill", "#999");

const tree = d3.tree()
  .nodeSize([VERTICAL_SPACING, HORIZONTAL_SPACING])
  .separation((a, b) => (a.parent === b.parent ? 1 : 2));

const getW = d => nodeDims.get(uniqueKey(d))?.w ?? d.rectW ?? DEFAULT_WH.w;
const anchorLeft = d => ({ x: d.y, y: d.x });
const anchorRight = d => ({ x: d.y + getW(d), y: d.x });

function measureAndCache(d, gEl) {
  const key = uniqueKey(d);
  if (nodeDims.has(key)) {
    const cached = nodeDims.get(key);
    d.rectW = cached.w;
    d.rectH = cached.h;
    return;
  }

  const lbl = gEl.select("text.label").node();
  const infoBtn = gEl.select("text.info-btn").node();
  const commentBtn = gEl.select("text.comment-btn").node();
  const padX = 8, padY = 6, btnGap = 6;

  if (lbl && infoBtn && commentBtn) {
    const bb = lbl.getBBox();
    const bbInfo = infoBtn.getBBox();
    const bbComment = commentBtn.getBBox();
    d.rectW = padX + bb.width + padX + bbInfo.width + btnGap + bbComment.width + padX;
    d.rectH = Math.max(bb.height, bbInfo.height) + padY * 2;
  } else {
    d.rectW = DEFAULT_WH.w;
    d.rectH = DEFAULT_WH.h;
  }
  nodeDims.set(key, { w: d.rectW, h: d.rectH });
}

function centerNode(d) {
  const k = d3.zoomTransform(svg.node()).k;
  const tx = width / 2 - k * (MARGIN.left + d.y);
  const ty = height / 2 - k * (MARGIN.top + d.x);
  svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
}

const controls = initControls({
  getRoot: () => root,
  setRoot: r => { root = r; },
  update,
  centerNode,
  getTierFilter: () => currentTierFilter,
  setTierFilter: f => { currentTierFilter = f; }
});

function update(source) {
  const layout = tree(root);
  const nodes = layout.descendants();
  const links = layout.links();

  const nodeSel = container.selectAll("g.node").data(nodes, uniqueKey);
  const enter = nodeSel.enter().append("g")
    .attr("class", "node")
    .attr("transform", `translate(${source.y0},${source.x0})`)
    .on("click", (e, d) => {
      if (controls.handleSearchNodeClick(d)) return;
      if (d.children) { d._children = d.children; d.children = null; }
      else if (d._children) { d.children = d._children; d._children = null; }
      update(d);
      centerNode(d);
    });

  enter.append("rect").attr("rx", 8).attr("ry", 8).attr("stroke", "#333").attr("stroke-width", 1);

  enter.append("text")
    .attr("class", "label")
    .attr("text-anchor", "start")
    .attr("dominant-baseline", "middle")
    .attr("fill", "#000")
    .text(nodeLabel);

  enter.append("text")
    .attr("class", "info-btn")
    .attr("text-anchor", "start")
    .attr("font-weight", "bold")
    .attr("fill", "#000")
    .style("cursor", "pointer")
    .attr("font-size", "20px")
    .attr("dy", "0.25em")
    .text("| i")
    .on("click", (e, d) => {
      e.stopPropagation();
      const tierStr = d.data?.tier != null ? ` (Tier ${d.data.tier})` : "";
      d3.select("#info-box").html(`
        <div style="flex: 0 0 auto; font-weight: bold; margin-bottom: 12px; border-bottom: 3px solid #000; padding-bottom: 4px; background: #f9f9f9;">
          ${escapeHTML(`Details for ${nodeLabel(d)}${tierStr}:`)}
        </div>
        <div style="flex: 1 1 auto; overflow-y: auto; min-height: 0; padding-right: 4px;">
          ${escapeHTML(getDescription(d)).replace(/\n/g, "<br/>")}
        </div>
      `);
    });

  enter.append("text")
    .attr("class", "comment-btn")
    .attr("text-anchor", "start")
    .attr("font-weight", "bold")
    .style("cursor", "pointer")
    .attr("font-size", "20px")
    .attr("dy", "0.25em")
    .text(d => {
      const user = getCurrentUser();
      return user && hasLocalUserComment(dashPath(d), user) ? "| ✓" : "| C";
    })
    .attr("fill", d => {
      const user = getCurrentUser();
      if (!user) return "#888";
      return hasLocalUserComment(dashPath(d), user) ? "#15803d" : "#000";
    })
    .on("click", (e, d) => {
      e.stopPropagation();
      if (!getCurrentUser()) {
        alert("Please log in with your name or ORCID in the top-right bar before adding a suggestion.");
        document.getElementById("username-input")?.focus();
        return;
      }
      controls.openCommentModal(d);
    });

  const nodeUpdate = enter.merge(nodeSel);

  nodeUpdate.transition().duration(300)
    .attr("transform", d => `translate(${d.y},${d.x})`)
    .style("opacity", d => (currentTierFilter === "all" || d.isTierMatch ? 1 : 0.4));

  nodeUpdate.select("rect")
    .attr("fill", nodeFill)
    .attr("stroke", d => {
      if (d.isSearchMatch) return "red";
      if (currentTierFilter !== "all" && d.isTierMatch) return "#e65100";
      return "#333";
    })
    .attr("stroke-width", d => (d.isSearchMatch || (currentTierFilter !== "all" && d.isTierMatch) ? 3 : 1));

  nodeUpdate.each(function (d) {
    const gEl = d3.select(this);
    measureAndCache(d, gEl);
    gEl.select("rect").attr("width", d.rectW).attr("height", d.rectH).attr("x", 0).attr("y", -d.rectH / 2);

    const lbl = gEl.select("text.label");
    const infoBtn = gEl.select("text.info-btn");
    const commentBtn = gEl.select("text.comment-btn");

    const padX = 8, btnGap = 6;
    const infoX = padX * 2 + lbl.node().getBBox().width;
    const commentX = infoX + infoBtn.node().getBBox().width + btnGap;

    lbl.attr("x", padX).attr("y", 0);
    infoBtn.attr("x", infoX).attr("y", 0);
    commentBtn.attr("x", commentX).attr("y", 0);
  });

  nodeSel.exit().transition().duration(300)
    .attr("transform", `translate(${source.y},${source.x})`)
    .style("opacity", 0)
    .remove();

  const linkSel = container.selectAll("path.link").data(links, d => uniqueKey(d.target));
  const linkEnter = linkSel.enter().insert("path", "g")
    .attr("class", "link")
    .attr("fill", "none")
    .attr("stroke", "#999")
    .attr("stroke-width", 2)
    .attr("d", d => {
      const a = anchorRight(d.source);
      return pathCubic(a.x, a.y, a.x, a.y);
    });

  linkEnter.merge(linkSel).transition().duration(300)
    .style("opacity", d => (currentTierFilter === "all" || d.target.isTierMatch ? 1 : 0.2))
    .attr("marker-end", d => (d.target?.data?.substitution ? "url(#arrow-subst)" : null))
    .attr("d", d => {
      const isSubst = !!d.target?.data?.substitution;
      const a1 = isSubst ? anchorRight(d.target) : anchorRight(d.source);
      const a2 = isSubst ? anchorLeft(d.source) : anchorLeft(d.target);
      return pathCubic(a1.x, a1.y, a2.x, a2.y);
    });

  linkSel.exit().transition().duration(300).remove();

  nodes.forEach(d => { d.x0 = d.x; d.y0 = d.y; });
}

fetch(`${CONFIG.DATA_URL}?cb=${Date.now()}`)
  .then(res => {
    if (!res.ok) throw new Error(`Failed to load ${CONFIG.DATA_URL}`);
    return res.json();
  })
  .then(data => {
    root = d3.hierarchy(data, childAccessor);
    root.x0 = 0;
    root.y0 = 0;
    root.each(d => {
      d._rawChildren = d.children ? [...d.children] : [];
      d.isTierMatch = true;
      d.isSearchMatch = false;
    });
    if (root.children) root.children.forEach(collapseSubtree);
    controls.applyTierFilter();
  })
  .catch(console.error);