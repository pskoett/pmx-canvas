import { useState } from 'preact/hooks';
import type { WorkspaceSettings } from '../../shared/workspace-settings.js';
import { requestJson } from '../state/intent-bridge';
import { workspaceSettings } from '../state/workspace-settings';

export function useWorkspaceToggle() {
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const toggleSetting = async (key: keyof WorkspaceSettings) => {
    if (savingSettings || !workspaceSettings.value) return;
    setSavingSettings(true);
    setSettingsError(false);
    try {
      const result = await requestJson<{ ok: boolean }>(
        'saveWorkspaceSettings',
        '/api/canvas/settings',
        { ok: false },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [key]: !workspaceSettings.value[key] }),
        },
      );
      // Ordered SSE/poll frames, never a late POST acknowledgement, own the switches.
      setSettingsError(result.ok !== true);
    } finally {
      setSavingSettings(false);
    }
  };
  return { savingSettings, settingsError, toggleSetting };
}
