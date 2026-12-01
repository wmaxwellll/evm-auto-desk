import {
  formatWorkflowRunsForUi,
  renderWorkflowStatusText,
} from "./workflowStatusRenderer.js";
import {
  buildRetroScreenView,
  getRetroPalette,
} from "./retroTheme.js";

export function buildTradingScreenModel(viewState = {}, themeId = "crtGreen") {
  const safeState = viewState && typeof viewState === "object" ? viewState : {};
  const rawWorkflowRuns = Array.isArray(safeState.workflowRuns)
    ? safeState.workflowRuns
    : [];
  const workflowItems = formatWorkflowRunsForUi(rawWorkflowRuns);
  const workflowStatusText = renderWorkflowStatusText(rawWorkflowRuns);

  const activeWorkflowCount = workflowItems.filter((item) => item.isActive).length;
  const attentionWorkflowCount = workflowItems.filter(
    (item) => item.needsAttention
  ).length;

  const baseModel = {
    ...safeState,
    workflowItems,
    workflowStatusText,
    activeWorkflowCount,
    attentionWorkflowCount,
    hasActiveWorkflows: activeWorkflowCount > 0,
    hasWorkflowAttention: attentionWorkflowCount > 0,
  };

  const retroView = buildRetroScreenView(baseModel, themeId);

  return {
    ...baseModel,
    retroThemeId: retroView.themeId,
    retroView,
  };
}

export function bindTradingScreenView(facade, onChange, initialThemeId = "crtGreen") {
  let activeThemeId = getRetroPalette(initialThemeId).id;

  if (!facade || typeof facade !== "object") {
    const fallbackModel = buildTradingScreenModel({}, activeThemeId);
    return {
      getScreenState: () => fallbackModel,
      setRetroTheme: (nextThemeId) => {
        activeThemeId = getRetroPalette(nextThemeId).id;
        const updated = buildTradingScreenModel({}, activeThemeId);
        if (typeof onChange === "function") {
          onChange(updated);
        }
        return updated;
      },
      unsubscribe: () => {},
    };
  }

  const readModel = () => {
    const viewState =
      typeof facade.getViewState === "function" ? facade.getViewState() : {};
    return buildTradingScreenModel(viewState, activeThemeId);
  };

  let current = readModel();
  if (typeof onChange === "function") {
    onChange(current);
  }

  const setRetroTheme = (nextThemeId) => {
    activeThemeId = getRetroPalette(nextThemeId).id;
    current = readModel();
    if (typeof onChange === "function") {
      onChange(current);
    }
    return current;
  };

  const unsubscribe =
    typeof facade.subscribe === "function"
      ? facade.subscribe(() => {
          current = readModel();
          if (typeof onChange === "function") {
            onChange(current);
          }
        })
      : () => {};

  return {
    getScreenState: () => readModel(),
    setRetroTheme,
    unsubscribe,
  };
}
