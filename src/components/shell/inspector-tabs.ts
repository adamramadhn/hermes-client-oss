export const INSPECTOR_TABS = ["Subagents", "Activity", "Artifacts"] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];
