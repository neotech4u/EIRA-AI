import { useEffect, useSyncExternalStore } from "react";
import { PREF_PANE_ID } from "../../constants";
import { panelStore, type PanelTab } from "../store";
import { AskTab } from "./AskTab";
import { OrganizeTab } from "./OrganizeTab";
import { DiscoverTab } from "./DiscoverTab";

interface SidePanelProps {
  onClose: () => void;
}

const TABS: Array<{ id: PanelTab; label: string; title: string }> = [
  { id: "ask", label: "Ask", title: "Ask about a passage or your papers" },
  { id: "organize", label: "Organize", title: "File and tag new papers" },
  { id: "discover", label: "Discover", title: "Find and import new papers" },
];

export function SidePanel({ onClose }: SidePanelProps) {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getSnapshot);

  useEffect(() => {
    void panelStore.refreshProviderLabel();
  }, []);

  const openSettings = () => {
    try {
      Zotero.Utilities.Internal.openPreferences(PREF_PANE_ID);
    } catch (error) {
      panelStore.setStatus(`Could not open Settings: ${String(error)}`);
    }
  };

  return (
    <div className="zrcopilot-panel" data-testid="zrcopilot-panel">
      <div className="zrcopilot-header">
        <div className="zrcopilot-brand" title="EIRA AI">
          <span className="zrcopilot-brand-mark" aria-hidden="true">
            ✦
          </span>
          <span className="zrcopilot-brand-name">EIRA AI</span>
        </div>
        <div className="zrcopilot-header-actions">
          <button
            type="button"
            className="zrcopilot-icon-button"
            title="Settings"
            aria-label="Settings"
            onClick={openSettings}
          >
            ⚙
          </button>
          <button
            type="button"
            className="zrcopilot-icon-button"
            title="Close side panel"
            aria-label="Close side panel"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="zrcopilot-tabs" role="tablist" aria-label="EIRA AI sections">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            title={tab.title}
            aria-selected={state.activeTab === tab.id}
            className={`zrcopilot-tab${
              state.activeTab === tab.id ? " zrcopilot-tab-active" : ""
            }`}
            onClick={() => panelStore.setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="zrcopilot-panel-body">
        {state.activeTab === "ask" && <AskTab />}
        {state.activeTab === "organize" && <OrganizeTab />}
        {state.activeTab === "discover" && <DiscoverTab />}
      </div>
    </div>
  );
}
