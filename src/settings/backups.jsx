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
  const [status, setStatus] = useState({});
  const [operation, setOperation] = useState('');
  const [feedback, setFeedback] = useState({});
  const running = useRef(null);
  const latest = useRef();
  latest.current = { flush, notify, busy, changing };
  const minutes = settings?.minutes || 0;
  const target = settings?.target;
  const repo = status.issue ? null : status.repo;

  // Serialize background inspections with pushes. A click or a scheduled
  // backup can wait for a local scan, but a scan never starts a backup.
  const perform = useCallback(async (action, { quiet, announce } = {}) => {
    if (running.current && !quiet) await running.current;
    const current = latest.current;
    if (!id || running.current || current.busy.current || current.changing) return;
    if (!quiet) setOperation(action.op);
    running.current = (async () => {
      try {
        if (action.op === 'run') await current.flush();
        const result = await gitBackup(id, action);
        setSettings(result.settings);
        if (action.op === 'inspect') setStatus(result);
        if (!quiet) setFeedback({ message: result.message, error: result.warning });
        if (announce && (result.warning || action.manual)) current.notify(result.warning || result.message);
      } catch (e) {
        const error = e.message || String(e);
        if (action.op === 'inspect') setStatus(old => ({ ...old, repo: null, setup: error }));
        if (!quiet) setFeedback({ error });
        if (announce) current.notify('Git backup paused. ' + error);
      }
      if (action.op !== 'inspect') {
        // Changes and conflict state may have changed even on a failed push.
        try {
          const next = await gitBackup(id, { op: 'inspect' });
          setStatus(next);
          setSettings(next.settings);
          if (next.issue) setFeedback({});
        } catch { /* Keep the original result until the next inspection. */ }
      }
    })().finally(() => {
      running.current = null;
      if (!quiet) setOperation('');
    });
    return running.current;
  }, [id]);

  const refresh = useCallback(() => perform({ op: 'inspect' }, { quiet: true }), [perform]);
  const inspect = useCallback(() => perform({ op: 'inspect', remote: true }), [perform]);
  useEffect(() => {
    if (!id) return;
    refresh();
    // Git can change the index without touching any visible workspace file.
    const timer = setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [id, refresh]);

  useEffect(() => {
    if (!minutes || !target) return;
    const timer = setInterval(() => perform({ op: 'run', manual: false, target }, { announce: true }), minutes * 60_000);
    return () => clearInterval(timer);
  }, [minutes, target, perform]);

  const error = status.issue || feedback.error || status.setup;
  const issue = status.issue || feedback.error || (minutes ? status.setup : null);
  const pending = !!settings?.pending && target === status.repo?.target;
  const run = () => perform({ op: 'run', manual: true, target: repo.target }, { announce: true });
  return {
    settings, repo, operation, status, refresh, inspect, issue, pending,
    feedback: { ...feedback, error },
    configure: minutes => perform({ op: 'configure', minutes, target: repo?.target || '' }),
    run,
    command: minutes && !operation && repo ? run : undefined,
    finish: () => running.current,
  };
}

export default function GitBackups({ workspace, backup, onOpen }) {
  useEnableWpCompatOverlaySlot();
  const { settings, repo, operation, feedback, inspect, refresh, configure, run } = backup;
  const enabled = !!settings?.minutes;
  const busy = !!operation;
  useEffect(() => {
    if (workspace.id) refresh();
  }, [workspace.id, refresh]);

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
      <Badge intent={feedback.error || (sameDestination && settings?.pending) ? 'medium' : enabled && !busy ? 'stable' : 'none'}>{status}</Badge>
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
