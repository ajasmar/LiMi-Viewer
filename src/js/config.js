export const CONFIG = {
  DATA_URL: "./data/LiMi_Model.json",

  // Repository for Schema Node Suggestions
  SCHEMA_GITHUB_OWNER: "QUAREP-LiMi",
  SCHEMA_GITHUB_REPO: "LiMi-model",

  // Separate Repository for Viewer Application Feedback
  VIEWER_GITHUB_OWNER: "ajasmar",
  VIEWER_GITHUB_REPO: "LiMi-Viewer",

  STORAGE_KEYS: {
    USER: "limi_viewer_current_user",
    COMMENTS: "limi_viewer_github_history"
  },
  LAYOUT: {
    MARGIN: { top: 20, right: 90, bottom: 150, left: 90 },
    VERTICAL_SPACING: 60,
    HORIZONTAL_SPACING: 320,
    DEFAULT_WH: { w: 120, h: 26 }
  }
};

const REMBI_COLOR_MAP = {
  "#b5d161": "REMBI Image Acquisition",
  "#d9e8b0": "REMBI Image Acquisition",
  "#9fc037": "REMBI Image Acquisition",
  "#e3ac82": "REMBI Study Component",
  "#f1d6c1": "REMBI Study Component",
  "#d37c38": "REMBI Study Component",
  "#fbae4d": "REMBI Biosample",
  "#fcd09a": "REMBI Biosample",
  "#dccc36": "REMBI Specimen",
  "#65ac6e": "REMBI Image Data",
  "#cde0f7": "OME Native",
  "#e4edf9": "OME Native"
};

export function getRembiCategory(colorHex) {
  return REMBI_COLOR_MAP[(colorHex || "").toLowerCase()] || "General";
}