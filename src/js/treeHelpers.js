export const childAccessor = d => (Array.isArray(d?.children) ? d.children : []);

export const nodeLabel = d => d.data?.name ?? "(unnamed)";

export const uniqueKey = d =>
  d.ancestors().map(nodeLabel).reverse().join("/");

export const dashPath = d =>
  d.ancestors().map(nodeLabel).reverse().join("-");

export function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, m => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[m]));
}

export function nodeFill(d) {
  if (!d.children && !d._children) return "#fafafa";
  if (d.data?.color) return d.data.color;
  if (d.data?.kind === "attribute") return "#6fa8dc";
  return d.depth === 0 ? "#888" : "#4b6cb7";
}

export function getDescription(d) {
  const desc = (d.data?.description || "").trim?.();
  if (desc) return desc;

  const k = d.data?.kind || "element";
  if (k === "attribute") {
    const bits = [
      d.data.type ? `type=${d.data.type}` : "type=unspecified",
      d.data.use ? `use=${d.data.use}` : null,
      d.data.default ? `default=${d.data.default}` : null,
      d.data.fixed ? `fixed=${d.data.fixed}` : null
    ].filter(Boolean).join(", ");
    const inh = d.data.inherited ? " (inherited)" : "";
    return `Attribute ${nodeLabel(d)} — ${bits}${inh}`;
  }

  const typeBits = [
    d.data?.type ? `type=${d.data.type}` : null,
    d.data?.baseType ? `extends=${d.data.baseType}` : null,
    d.data?.minOccurs != null ? `minOccurs=${d.data.minOccurs}` : null,
    d.data?.maxOccurs != null ? `maxOccurs=${d.data.maxOccurs}` : null
  ].filter(Boolean).join("; ");

  return `Element ${nodeLabel(d)}${typeBits ? " — " + typeBits : ""}`;
}

export function pathCubic(x1, y1, x2, y2) {
  const xm = x1 + (x2 - x1) * 0.75;
  return `M${x1},${y1}C${xm},${y1} ${xm},${y2} ${x2},${y2}`;
}

export function collapseSubtree(d) {
  if (d.children) {
    d._children = d.children;
    d._children.forEach(collapseSubtree);
    d.children = null;
  } else if (d._children) {
    d._children.forEach(collapseSubtree);
  }
}

export function expandSubtree(d) {
  const children = d._rawChildren || [...(d.children || []), ...(d._children || [])];
  if (children.length > 0) {
    d.children = children;
    d._children = null;
    d.children.forEach(expandSubtree);
  }
}