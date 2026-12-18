import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@wordpress/components';
import { Stack, SwitchControl, Text } from '@wordpress/ui';
import { version } from '../../package.json';
import { checkUpdate, desktop, installUpdate } from '../api.mjs';

const key = 'whitman:updates';
const resumeKey = 'whitman:resume-after-update';
const day = 24 * 60 * 60 * 1000;

function preferences() {
  let saved;
  try { if (desktop) saved = JSON.parse(localStorage.getItem(key)); } catch { /* Use defaults. */ }
  const automatic = saved?.automatic !== false;
  // A release cached by an older build must never prompt again after restart.
  return saved?.version === version ? { ...saved, automatic } : { version, automatic };
}

// Owned by the app, so opening another folder does not restart the daily timer.
export function useUpdates() {
  const [state, setState] = useState(preferences);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  useEffect(() => {
    if (!desktop) return;
    try { localStorage.setItem(key, JSON.stringify(state)); }
    catch { setError('Couldn’t save the update preferences.'); }
  }, [state]);

  const check = useCallback(async () => {
    if (!desktop || inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    setError('');
    setState(prev => ({ ...prev, attempted: Date.now() }));
    try {
      const release = await checkUpdate();
      setState(prev => ({ ...prev, checked: Date.now(), release, deferred: false }));
    } catch (e) {
      setError(e.message || 'Couldn’t check for updates. Please try again.');
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!desktop || !state.automatic) return;
    const elapsed = Date.now() - (state.attempted || 0);
    const timer = setTimeout(check, elapsed < 0 ? 0 : Math.max(0, day - elapsed));
    return () => clearTimeout(timer);
  }, [state.automatic, state.attempted, check]);

  return {
    ...state, checking, error, check,
    setAutomatic: automatic => setState(prev => ({ ...prev, automatic })),
    later: () => setState(prev => ({ ...prev, deferred: true })),
  };
}

// Resume the active workspace once, even if another folder is the startup default.
export function startupFolder(library) {
  let resume;
  try {
    const raw = localStorage.getItem(resumeKey);
    localStorage.removeItem(resumeKey);
    resume = JSON.parse(raw);
  } catch { /* Fall back to the main workspace. */ }
  if (resume?.version === version && library.folders.some(item => item.id === resume.id)) return resume.id;
  return library.main;
}

export async function restartWithUpdate(id, target) {
  if (id) localStorage.setItem(resumeKey, JSON.stringify({ id, version: target }));
  try { await installUpdate(target); }
  catch (e) {
    localStorage.removeItem(resumeKey);
    throw e;
  }
}

export default function Updates({ updates, onInstall, onClose }) {
  const { automatic, setAutomatic, checked, checking, check, release, error, later } = updates;
  const lastCheck = checked && new Date(checked).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return <Stack direction="column" gap="xl">
    <Stack align="center" justify="space-between" gap="md" wrap="wrap">
      <Stack direction="column" gap="xs">
        <Text>Whitman {version}</Text>
        <Text variant="body-sm" className="workspace-path">
          {lastCheck ? 'Last checked ' + lastCheck : 'No successful checks yet'}
        </Text>
      </Stack>
      <Button variant="secondary" disabled={checking} isBusy={checking} onClick={check}>
        {checking ? 'Checking…' : 'Check for updates'}
      </Button>
    </Stack>
    <SwitchControl label="Automatically check for updates" checked={automatic}
      description="Check GitHub once a day while Whitman is open. You choose when to install."
      onCheckedChange={setAutomatic} />
    {error && <span role="alert" className="settings-error">{error}</span>}
    {release ? <Stack direction="column" gap="md">
      <Text variant="heading-md" render={<h4 />} role="status">Whitman {release.version} is available</Text>
      {release.notes && <Text className="update-notes">{release.notes}</Text>}
      <Stack align="center" gap="sm" wrap="wrap">
        <Button variant="primary" disabled={checking} onClick={() => onInstall(release.version)}>Install and Restart</Button>
        <Button variant="tertiary" onClick={() => { later(); onClose(); }}>Later</Button>
      </Stack>
    </Stack> : checked && !error && !checking && <Text role="status">Whitman is up to date.</Text>}
  </Stack>;
}
