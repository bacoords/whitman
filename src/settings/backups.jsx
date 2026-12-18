import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@wordpress/components';
import { Badge, SelectControl, Stack, SwitchControl, Text, useEnableWpCompatOverlaySlot } from '@wordpress/ui';
import { gitBackup } from '../api.mjs';

const intervals = [5, 15, 30, 60].map(minutes => ({
  value: String(minutes), label: 'Every ' + minutes + ' minutes',
}));

// Owned by the active workspace, so closing Settings keeps the timer running.
// The native store owns the approved destination and any pending local commit.
export function useGitBackups(folder, { flush, notify, busy, changing }) {
  const id = folder?.id;
  const [settings, setSettings] = useState(folder?.backup);
  const [repo, setRepo] = useState(null);
  const [operation, setOperation] = useState('');
  const [feedback, setFeedback] = useState({});
  const running = useRef(null);
  const latest = useRef();
  latest.current = { flush, notify, busy, changing };
  const minutes = settings?.minutes || 0;
  const target = settings?.target;

  const perform = useCallback((action, announce = false) => {
    const current = latest.current;
    if (!id || running.current || current.busy.current || current.changing) return;
    setOperation(action.op);
    setFeedback({});
    running.current = (async () => {
      try {
        if (action.op === 'run') await current.flush();
        const result = await gitBackup(id, action);
        setSettings(result.settings);
        if (result.repo) setRepo(result.repo);
        setFeedback({ message: result.message, error: result.warning });
        if (announce && (result.warning || action.manual)) current.notify(result.warning || result.message);
      } catch (e) {
        const error = e.message || String(e);
        setFeedback({ error });
        if (action.op === 'inspect' || action.op === 'run') setRepo(null);
        if (announce) current.notify('Git backup paused. ' + error);
      }
    })().finally(() => {
      running.current = null;
      setOperation('');
    });
  }, [id]);

  useEffect(() => {
    if (!minutes || !target) return;
    const timer = setInterval(() => perform({ op: 'run', manual: false, target }, true), minutes * 60_000);
    return () => clearInterval(timer);
  }, [minutes, target, perform]);

  const inspect = useCallback(async () => {
    // Settings can open while a scheduled push is still running.
    if (running.current) await running.current;
    return perform({ op: 'inspect' });
  }, [perform]);
  return {
    settings, repo, operation, feedback, inspect,
    async configure(minutes) {
      await perform({ op: 'configure', minutes, target: repo?.target || '' });
      if (!minutes && !repo) inspect();
    },
    run: () => perform({ op: 'run', manual: true, target: repo.target }),
    command: minutes && !operation ? () => perform({ op: 'run', manual: true, target }, true) : undefined,
    finish: () => running.current,
  };
}

export default function GitBackups({ workspace, backup, onOpen }) {
  useEnableWpCompatOverlaySlot();
  const { settings, repo, operation, feedback, inspect, configure, run } = backup;
  const enabled = !!settings?.minutes;
  const busy = !!operation;
  useEffect(() => {
    if (workspace.id) inspect();
  }, [workspace.id, inspect]);

  if (!workspace.id) return <Stack direction="column" align="start" gap="lg">
    <Text>Open a workspace in a Git repository to set up backups.</Text>
    <Button variant="secondary" onClick={onOpen}>Open folder…</Button>
  </Stack>;

  const sameDestination = !repo || settings?.target === repo.target;
  const lastPush = settings?.lastPush && sameDestination
    ? new Date(settings.lastPush * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : null;
  const status = operation === 'inspect' ? 'Checking repository…'
    : operation === 'configure' ? (enabled ? 'Saving…' : 'Checking remote…')
    : operation === 'run' ? 'Backing up…'
    : settings?.pending && settings.target === repo?.target ? 'Push pending'
    : feedback.error ? (enabled ? 'Paused' : 'Needs attention')
    : !repo ? 'Check setup' : enabled ? 'Enabled' : 'Remote configured';

  return <Stack direction="column" gap="lg" className="git-backups">
    <Stack justify="space-between" align="center" gap="sm">
      <Stack align="center" gap="sm" wrap="wrap">
        <strong>{workspace.name}</strong>
        <Badge intent={feedback.error || (sameDestination && settings?.pending) ? 'medium' : enabled && !busy ? 'stable' : 'none'}>{status}</Badge>
      </Stack>
      <Button variant="tertiary" size="compact" disabled={busy} onClick={inspect}>Check again</Button>
    </Stack>
    {repo && <dl className="git-destination">
      <dt>Repository</dt><dd>{repo.root}</dd>
      <dt>Branch</dt><dd>{repo.branch} → {repo.remote}/{repo.remoteBranch}</dd>
      <dt>Remote</dt><dd>{repo.destination}</dd>
    </dl>}
    {feedback.error && <span className="settings-error" role="alert">{feedback.error}</span>}
    <SwitchControl label="Automatic backups" checked={enabled} disabled={busy || (!repo && !enabled)}
      onCheckedChange={on => configure(on ? 15 : 0)}
      description="Commit and push visible Markdown changes, including deletions, while this workspace is open." />
    {enabled && <SelectControl label="Backup interval" items={intervals}
      value={intervals.find(item => item.value === String(settings.minutes))}
      disabled={busy || !repo} onValueChange={item => item && configure(Number(item.value))} />}
    <Stack align="center" justify="space-between" gap="md">
      <Stack direction="column" gap="xs">
        <Text variant="body-sm" className="workspace-path">{lastPush ? 'Last push · ' + lastPush : 'No backups yet'}</Text>
        {feedback.message && <Text role="status">{feedback.message}</Text>}
      </Stack>
      <Button variant="secondary" disabled={!repo || busy} isBusy={operation === 'run'} onClick={run}>Back up now</Button>
    </Stack>
  </Stack>;
}
