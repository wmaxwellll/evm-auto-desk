import { formatWorkflowRunsForUi } from "./workflowStatusRenderer.js";

export const RETRO_PALETTES = {
  crtGreen: {
    id: "crtGreen",
    label: "P1 PHOSPHOR GREEN (1987)",
    bg: "#050A05",
    surface: "#0B150B",
    surfaceAlt: "#101F10",
    border: "#29CC52",
    textPrimary: "#33FF66",
    textSecondary: "#1E8E3E",
    accent: "#66FF99",
    warn: "#FFB000",
    error: "#FF3B30",
    inverseBg: "#33FF66",
    inverseText: "#050A05",
  },
  amberCrt: {
    id: "amberCrt",
    label: "AMBER MONOCHROME (1986)",
    bg: "#090500",
    surface: "#140B00",
    surfaceAlt: "#1F1200",
    border: "#D98A00",
    textPrimary: "#FFB000",
    textSecondary: "#995E00",
    accent: "#FFD04D",
    warn: "#FFE680",
    error: "#FF453A",
    inverseBg: "#FFB000",
    inverseText: "#090500",
  },
  vga91: {
    id: "vga91",
    label: "EARLY 90S VGA DESK (1991)",
    bg: "#0E141B",
    surface: "#18222F",
    surfaceAlt: "#202E3F",
    border: "#68D8D6",
    textPrimary: "#E6F1FF",
    textSecondary: "#7F9BB3",
    accent: "#39FF14",
    warn: "#FFBE0B",
    error: "#FF3366",
    inverseBg: "#000080",
    inverseText: "#FFFFFF",
  },
};

export const RETRO_TYPOGRAPHY = {
  fontFamily:
    '"Courier New", "Lucida Console", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  letterSpacing: "0.06em",
  lineHeight: 1.35,
  borderRadiusPx: 0,
  borderWidthPx: 1,
  shadow: "none",
  scanlineOpacity: 0.12,
};

export function getRetroPalette(themeId = "crtGreen") {
  return RETRO_PALETTES[themeId] || RETRO_PALETTES.crtGreen;
}

export function buildRetroScreenView(screenModel = {}, themeId = "crtGreen") {
  const safeModel = screenModel && typeof screenModel === "object" ? screenModel : {};
  const palette = getRetroPalette(themeId);
  const items = Array.isArray(safeModel.workflowItems)
    ? safeModel.workflowItems
    : formatWorkflowRunsForUi(safeModel.workflowRuns || []);

  const headerLine =
    `=== EVM-AUTO-DESK // ${palette.label} === ` +
    `ACTIVE:${safeModel.activeWorkflowCount ?? items.filter((i) => i.isActive).length} ` +
    `ATTN:${safeModel.attentionWorkflowCount ?? items.filter((i) => i.needsAttention).length}`;

  const lines =
    items.length === 0
      ? ["[IDLE] NO ACTIVE CROSS-CHAIN WORKFLOWS IN MEMORY."]
      : items.map((item) => {
          const prefix = item.needsAttention ? ">>" : item.isActive ? "*>" : "--";
          const txPart = item.txHash ? ` [${String(item.txHash).slice(0, 10)}]` : "";
          return `${prefix} [${item.badge}] ${item.runId} :: ${item.detail}${txPart}`;
        });

  return {
    themeId: palette.id,
    palette,
    typography: RETRO_TYPOGRAPHY,
    headerLine,
    terminalLines: lines,
    terminalText: [headerLine, ...lines].join("\n"),
    items,
  };
}
