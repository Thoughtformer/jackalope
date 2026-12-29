import { randomUUID } from 'node:crypto';
import { requireGitAvailable } from './git-workspace.mjs';
import { loadTrustedRegistry } from './agent-registry.mjs';
import { isOrchestrationEnabled, loadProjectProfile } from './project-profile.mjs';
import { readGuard } from './run-guard.mjs';
import { runVerifyCommand } from './verify.mjs';
import { canWrite } from './allocation-config.mjs';
import { parseRoutingToml } from './mux/router.mjs';
import { isKnownTask, taskLabelFor, taskLabels, workflows } from './workflows.mjs';
import { computeWorkflowRequirements, formatRequirementsPrompt } from './workflow-requirements.mjs';
import { appendActivity } from './activity-record.mjs';

export async function handleJobs(action, input, context) {
  const { mutate, newJob, findJob, makeError, timestamp, transition, state, dispatch, record, active, pump, terminal, text, checkpoint, redact, addAttempt, addNote, refresh, findNote, localPath, root, baselineScript, execute, oneLine, agentCapabilities, slug, saveMarkdown, workflowsFolder, readMarkdown, handle, stateDirectory, base } = context;
  switch (action) {
      case 'job.create':
        return mutate((current) => newJob(current, input));
      case 'job.approve':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status !== 'awaiting-approval') throw makeError(409, 'Job is not waiting for approval');
          job.approvedAt = timestamp();
          return transition(current, job, 'queued', 'Workspace access approved by the user');
        });
      case 'job.run': {
        // whenReady: wait for a free slot instead of failing when limits are reached, and start by itself.
        const deferred = input.whenReady === true;
        if (deferred) mutate((current) => { const job = findJob(current, input.jobId); if (job.status === 'queued') job.autoStart = true; });
        const queued = state().jobs.find((item) => item.id === input.jobId);
        return dispatch(input.jobId, Boolean(queued?.workflowRunId) || deferred) ?? findJob(state(), input.jobId);
      }
      case 'runs.stopAll': {
        // Kill switch: pause first so nothing new starts, then cancel everything that is running.
        const stopped = mutate((current) => {
          current.preferences.guard = { ...readGuard(current.preferences), paused: true };
          const running = current.jobs.filter((job) => job.status === 'running');
          for (const job of running) transition(current, job, 'cancelled', 'Stopped by the Stop all runs switch');
          record(current, 'guard', `Runs paused. ${running.length} running job(s) stopped.`);
          return running.map((job) => job.id);
        });
        for (const jobId of stopped) active.get(jobId)?.controller.abort();
        return { paused: true, stopped: stopped.length };
      }
      case 'runs.resume': {
        mutate((current) => {
          current.preferences.guard = { ...readGuard(current.preferences), paused: false };
          record(current, 'guard', 'Runs resumed.');
        });
        pump();
        return { paused: false };
      }
      case 'job.cancel': {
        const result = mutate((current) => {
          const job = findJob(current, input.jobId);
          if (terminal.has(job.status)) throw makeError(409, 'Job has already ended');
          return transition(current, job, 'cancelled', 'Job cancelled by the user');
        });
        active.get(input.jobId)?.controller.abort();
        return result;
      }
      case 'job.attachSession':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status !== 'queued' || job.providerId !== 'codex') throw makeError(409, 'Queue a pinned Codex job first');
          job.sessionId = text(input.sessionId, 'Codex session ID', 100);
          record(current, 'session', 'Linked existing Codex session', job);
          return job;
        });
      case 'job.resume':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (!['awaiting-input', 'interrupted'].includes(job.status)) throw makeError(409, 'Job is not paused');
          return transition(current, job, job.access === 'workspace' ? 'awaiting-approval' : 'queued', 'Provider resume is ready for dispatch');
        });
      case 'job.handoff':
        return mutate((current) => {
          const job = findJob(current, input.jobId);
          if (job.status === 'running') throw makeError(409, 'Wait for a safe checkpoint or cancel the running job first');
          const provider = input.providerId ? context.providers.find((item) => item.id === input.providerId) : null;
          if (input.providerId && !provider?.available) throw makeError(400, 'Provider is unavailable');
          checkpoint(current, job, 'User-requested handoff', provider?.id);
          if (!provider) return job;
          if (job.providerId !== provider.id) job.sessionId = null;
          job.providerId = provider.id;
          job.providerPinned = true;
          job.model = null;
          job.modelPinned = false;
          job.effort = null;
          if (provider.mode === 'manual') return transition(current, job, 'awaiting-handoff', `Handoff ready for ${provider.label}`);
          return transition(current, job, job.access === 'workspace' ? 'awaiting-approval' : 'queued', `Reassigned to ${provider.label}`);
        });
      case 'job.import': {
        const job = mutate((current) => {
          const changed = findJob(current, input.jobId);
          if (!['awaiting-handoff', 'awaiting-input'].includes(changed.status)) throw makeError(409, 'Job is not waiting for a result');
          changed.output = redact(text(input.text, 'Result', 24000));
          changed.manualResult = { providerId: changed.providerId, text: changed.output, at: timestamp() };
          const attempt = addAttempt(changed, changed);
          attempt.source = 'manual';
          attempt.endedAt = timestamp();
          if (changed.type === 'chat') addNote(current, changed.output, changed.providerId ?? 'external', changed.id);
          return transition(current, changed, changed.requireSignoff ? 'awaiting-signoff' : 'completed', 'User imported the provider result');
        });
        if (job.workflowRunId) pump();
        return job;
      }
      case 'job.followup':
        if (!context.providers.length) await refresh();
        return mutate((current) => {
          const parent = findJob(current, input.jobId);
          if (!parent.manualResult || !(parent.manualResult.text ?? parent.output)) throw makeError(409, 'Import the external reply first');
          if (input.providerId && !context.providers.some((item) => item.id === input.providerId && item.mode === 'cli' && item.available)) {
            throw makeError(400, 'Choose an available subscription CLI');
          }
          const objective = findNote(current, parent.noteId);
          const note = addNote(current, `Continue job ${parent.id} using its imported reply.\n\nOriginal objective:\n${objective.text}`.slice(0, 4000), 'user', parent.id);
          return newJob(current, { noteId: note.id, task: 'conversation', parentId: parent.id,
            providerId: input.providerId, access: 'read-only', requireSignoff: false }, { type: 'chat' });
        });
      case 'job.verify': {
        const before = findJob(state(), input.jobId);
        if (!['completed', 'verified', 'awaiting-signoff'].includes(before.status)) throw makeError(409, 'Finish execution first');
        const cwd = before.worktree?.path ?? localPath(root, before.cwd);
        const profile = loadProjectProfile(root);
        const requestedCheck = input.check ?? (profile.verifyCommand ? 'project' : null);
        if (!requestedCheck) {
          throw makeError(400, 'Declare verify_command in jackalope.toml or specify an explicit verification check.');
        }
        let checked;
        if (requestedCheck === 'project') {
          if (!profile.verifyCommand) throw makeError(400, 'Declare verify_command in jackalope.toml to run project verification.');
          const res = await runVerifyCommand(cwd, profile.verifyCommand, { timeoutMs: (profile.verifyTimeoutSeconds ?? 600) * 1000 });
          checked = { status: res.exitCode, stdout: res.output, stderr: '', error: null };
        } else {
          let command = process.execPath;
          let args;
          switch (requestedCheck) {
            case 'baseline': args = [baselineScript]; break;
            case 'syntax': args = ['--check', localPath(cwd, input.path)]; break;
            case 'git-diff': requireGitAvailable(); command = 'git'; args = ['diff', '--check']; break;
            default: throw makeError(400, 'Unknown verification check');
          }
          checked = await execute(command, args, { cwd, encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer: 160000 })
            .then((result) => ({ ...result, status: 0 }), (error) => ({
              status: Number.isInteger(error.code) ? error.code : null, stdout: error.stdout ?? '',
              stderr: error.stderr ?? '', error: Number.isInteger(error.code) ? null : error,
            }));
        }
        return mutate((current) => {
          const job = findJob(current, before.id);
          if (job.updatedAt !== before.updatedAt) throw makeError(409, 'Job changed while verification was running');
          job.verification = { check: requestedCheck, path: input.path || null, passed: checked.status === 0,
            exitCode: checked.status, output: redact(checked.error?.message || checked.stdout + checked.stderr).slice(0, 16000), createdAt: timestamp() };
          const status = job.requireSignoff && !job.signoff ? 'awaiting-signoff' : job.verification.passed ? 'verified' : 'completed';
          return transition(current, job, status, `${job.verification.check} ${job.verification.passed ? 'passed' : 'failed'}`);
        });
      }
      case 'job.repair':
        return mutate((current) => {
          const parent = findJob(current, input.jobId);
          if (!parent.verification || parent.verification.passed || parent.repairJobId || parent.recheck) {
            throw makeError(409, 'A failed verification permits one repair pass');
          }
          if (parent.verification.check === 'baseline') throw makeError(409, 'Restore the original sources before re-running the baseline');
          const objective = findNote(current, parent.noteId);
          const source = addNote(current, redact(`Repair the failed verification for job ${parent.id}.\n\n${objective.text}\n\nCheck output:\n${parent.verification.output}`).slice(0, 4000), 'workspace', parent.id);
          const repair = newJob(current, { noteId: source.id, task: 'implementation', access: 'workspace',
            cwd: parent.cwd, parentId: parent.id, owner: 'Verification repair', requireSignoff: parent.requireSignoff },
          { worktree: parent.worktree, isolate: parent.isolate, allowedPaths: parent.allowedPaths ?? [],
            recheck: { check: parent.verification.check, path: parent.verification.path } });
          parent.repairJobId = repair.id;
          record(current, 'repair', 'Repair created. Approve the scoped change to run it and rerun the same check.', repair);
          return repair;
        });
      case 'job.signoff': {
        const job = mutate((current) => {
          const item = findJob(current, input.jobId);
          if (!['awaiting-signoff', 'completed', 'verified'].includes(item.status)) throw makeError(409, 'Finish execution first');
          item.signoff = { text: text(input.text, 'Signoff', 1200), by: input.by ? text(input.by, 'Reviewer', 120) : 'Workspace user', createdAt: timestamp() };
          return transition(current, item, item.verification?.passed ? 'verified' : 'completed', `Signed off by ${item.signoff.by}`);
        });
        if (job.workflowRunId) pump();
        return job;
      }
      case 'workflow.save': {
        if (input.metadata) return Object.fromEntries([...Object.keys(taskLabels), ...Object.keys(context.allocation.tasks ?? {})]
          .map((task) => [task, { label: taskLabelFor(task, context.allocation), writes: canWrite(task, context.allocation) }]));
        if (!context.providers.length) await refresh();
        if (!Array.isArray(input.steps) || !input.steps.length) throw makeError(400, 'Step 1: Enter at least one workflow step');
        if (input.steps.length > 50) throw makeError(400, 'Step 51: More than 50 steps');
        const ids = new Set();
        const steps = input.steps.map((step, index) => {
          const title = `Step ${step?.id || index + 1}`;
          const fail = (message) => { throw makeError(400, `${title}: ${message}`); };
          if (typeof step?.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(step.id)) fail('Invalid id');
          if (ids.has(step.id)) fail('Duplicate id');
          ids.add(step.id);
          let label, details;
          try { label = oneLine(step.name, 'Task name', 80); details = oneLine(step.description, 'Task description', 240); }
          catch (error) { fail(error.message); }
          if (!isKnownTask(step.task, context.allocation)) fail('Unknown task');
          const access = step.access ?? 'read-only';
          if (!['read-only', 'workspace'].includes(access)) fail('Unknown access');
          if (access === 'workspace' && !canWrite(step.task, context.allocation)) fail('Task cannot write; a custom task can opt in with writes = true');
          const requires = step.requires ?? [];
          if (!Array.isArray(requires) || requires.some((id) => typeof id !== 'string')) fail('Invalid requires list');
          const agent = step.agent || null;
          if (agent) {
            const provider = context.providers.find((item) => item.id === agent);
            const manifest = context.agentRegistry.byProviderId.get(agent);
            if (!provider || !manifest) fail('Unknown pinned agent');
            if (access === 'workspace' && (!provider.supportsWorkspaceWrite || !agentCapabilities(manifest).workspaceWrite)) fail('Pinned agent does not support workspace-write');
          }
          return { id: step.id, name: label, description: details, task: step.task, access, requires, ...(agent ? { agent } : {}) };
        });
        const byId = new Map(steps.map((step) => [step.id, step]));
        for (const step of steps) for (const id of step.requires) if (!byId.has(id)) throw makeError(400, `Step ${step.id}: Unknown requires id ${id}`);
        const visiting = new Set(), visited = new Set();
        const visit = (step) => {
          if (visiting.has(step.id)) throw makeError(400, `Step ${step.id}: Dependency cycle`);
          if (visited.has(step.id)) return;
          visiting.add(step.id);
          for (const id of step.requires) visit(byId.get(id));
          visiting.delete(step.id); visited.add(step.id);
        };
        for (const step of steps) visit(step);
        const earlier = new Set();
        for (const step of steps) {
          for (const id of step.requires) if (!earlier.has(id)) throw makeError(400, `Step ${step.id}: Requires must name an earlier step: ${id}`);
          earlier.add(step.id);
        }
        if (input.validateOnly) return steps;
        const name = oneLine(input.name, 'Workflow name', 100);
        const description = oneLine(input.description, 'Description', 240);
        let id = slug(name) + '.md';
        if (input.fromShippedStarter && id === 'plan-build-verify-review.md') {
          id = 'plan-build-verify-review-copy.md';
        }
        const blocks = steps.map((step) => '```toml\nstep = { ' + Object.entries(step).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ') + ' }\n```');
        saveMarkdown(workflowsFolder(), id, { name, description, format: 'jackalope-steps-v2' }, ['## Steps', ...blocks].join('\n\n'));
        return { id, folder: workflowsFolder() };
      }
      case 'workflow.requirements': {
        const file = typeof input.workflowId === 'string' && /\.md$/i.test(input.workflowId)
          ? readMarkdown(workflowsFolder(), input.workflowId) : null;
        let v2Steps;
        if (file?.format === 'jackalope-steps-v2') {
          const blocks = [...file.body.matchAll(/```toml\s*\r?\n([\s\S]*?)\r?\n```/g)];
          if (blocks.length) {
            const parsed = blocks.map((block, index) => {
              try {
                if (!/^[ \t]*step[ \t]*=[ \t]*\{[^\r\n]*\}[ \t]*$/.test(block[1])) throw new Error('Expected a single inline step table');
                return parseRoutingToml(block[1]).step;
              } catch (error) { throw makeError(400, `Step ${index + 1}: ${error.message}`); }
            });
            v2Steps = await handle('workflow.save', { steps: parsed, validateOnly: true });
          }
        }
        const workflow = file ? (() => {
          if (v2Steps) return { id: input.workflowId, name: file.name, steps: v2Steps.map((step) => ({ ...step, label: step.name })) };
          return {
            id: input.workflowId,
            name: file.name,
            steps: [{ id: '0', label: file.name, task: Object.hasOwn(taskLabels, file.name) ? file.name : 'analysis', access: 'read-only', requires: [] }],
          };
        })() : workflows.find((item) => item.id === input.workflowId);
        if (!workflow) throw makeError(404, 'Workflow not found');

        const registry = loadTrustedRegistry({ stateDir: stateDirectory });
        const readyAgentIds = new Set();
        for (const provider of context.providers) {
          if (provider.available && (provider.mode === 'cli' || provider.usagePoll || provider.terminalCli)) {
            const mapped = registry.byProviderId.get(provider.id)?.id ?? provider.id;
            readyAgentIds.add(mapped);
          }
        }
        const openTerminals = Array.isArray(input.openTerminals) ? input.openTerminals : [];
        const projectRoot = typeof input.projectRoot === 'string' && input.projectRoot ? input.projectRoot : root;
        const req = computeWorkflowRequirements({
          workflow,
          allocation: context.allocation,
          preferences: state().preferences,
          registry,
          readyAgentIds,
          openTerminals,
          projectRoot,
        });
        const hasExistingAgentPane = Boolean(input.hasExistingAgentPane);
        return {
          ...req,
          prompt: formatRequirementsPrompt(req, { hasExistingAgentPane }),
        };
      }
      case 'workflow.resume': {
        pump();
        return { resumed: true };
      }
      case 'workflow.start': {
        const targetRoot = typeof input.projectRoot === 'string' && input.projectRoot ? input.projectRoot : root;
        if (!isOrchestrationEnabled(targetRoot)) {
          throw makeError(409, 'Orchestration is off for this project. Turn it on in Project team to start a workflow.');
        }
        const file = typeof input.workflowId === 'string' && /\.md$/i.test(input.workflowId)
          ? readMarkdown(workflowsFolder(), input.workflowId) : null;
        let v2Steps;
        if (file?.format === 'jackalope-steps-v2') {
          const blocks = [...file.body.matchAll(/```toml\s*\r?\n([\s\S]*?)\r?\n```/g)];
          if (!blocks.length || file.body.replace(/```toml\s*\r?\n[\s\S]*?\r?\n```/g, '').replace(/^## Steps\s*/, '').trim()) throw makeError(400, 'Step 1: Invalid TOML blocks');
          const parsed = blocks.map((block, index) => {
            try {
              if (!/^[ \t]*step[ \t]*=[ \t]*\{[^\r\n]*\}[ \t]*$/.test(block[1])) throw new Error('Expected a single inline step table');
              return parseRoutingToml(block[1]).step;
            } catch (error) { throw makeError(400, `Step ${index + 1}: ${error.message}`); }
          });
          v2Steps = await handle('workflow.save', { steps: parsed, validateOnly: true });
        }
        const workflow = file ? (() => {
          if (v2Steps) return { steps: v2Steps.map((step) => ({ ...step, label: step.name })) };
          let steps = [{ label: file.name, description: file.body }];
          if (file.format === 'jackalope-steps') {
            const lines = file.body.split(/\r?\n/);
            if (lines.shift() !== '## Steps' || !lines.length || lines.length > 100 || lines.length % 2) throw makeError(400, 'Invalid workflow steps');
            steps = [];
            for (let i = 0; i < lines.length; i += 2) {
              const marker = `${i / 2 + 1}. `;
              const indent = ' '.repeat(marker.length);
              if (!lines[i].startsWith(marker) || !lines[i + 1].startsWith(indent)) throw makeError(400, 'Invalid workflow step');
              steps.push({
                label: oneLine(lines[i].slice(marker.length), 'Task name', 80),
                description: oneLine(lines[i + 1].slice(indent.length), 'Task description', 240),
              });
            }
          }
          return { steps: steps.map((step, index) => ({
            ...step, id: String(index), task: Object.hasOwn(taskLabels, step.label) ? step.label : 'analysis',
            requires: index ? [String(index - 1)] : [], access: 'read-only',
          })) };
        })() : workflows.find((item) => item.id === input.workflowId);
        if (!workflow) throw makeError(404, 'Workflow not found');
        const run = mutate((current) => {
          const latestNote = file && !input.noteId && [...base.snapshot().notes, ...current.notes]
            .filter((note) => (note.role ?? 'user') === 'user')
            .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).at(-1);
          const noteId = input.noteId || (file && (latestNote?.id || addNote(current, file.description || file.name, 'workflow').id));
          const workflowRunId = randomUUID();
          let parentId = null;
          return workflow.steps.map((step) => {
            const item = newJob(current, { ...input, noteId, task: step.task, access: step.access, owner: step.label, parentId,
              ...(v2Steps ? { providerId: step.agent || undefined, isolate: step.access === 'workspace' } : {}) },
              { workflowRunId, projectRoot: targetRoot, stepId: step.id, requires: step.requires, stepDescription: step.description });
            parentId ??= item.id;
            return item;
          });
        });
        pump();
        try {
          appendActivity(targetRoot, {
            agentId: '',
            paneName: '',
            eventType: 'workflow.started',
            detail: `Started workflow ${file?.name || workflow.label || input.workflowId}`,
          });
        } catch {}
        return run;
      }
  }
}
