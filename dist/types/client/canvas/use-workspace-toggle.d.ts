import type { WorkspaceSettings } from '../../shared/workspace-settings.js';
export declare function useWorkspaceToggle(): {
    savingSettings: boolean;
    settingsError: boolean;
    toggleSetting: (key: keyof WorkspaceSettings) => Promise<void>;
};
