import { launch, resolveProviderCommand } from './providers.mjs';
import {  updateAgentAllocation } from './allocation-config.mjs';
import { disableAgent, isPrerequisiteAvailable, loadAgentCatalog, probeAgentSignInStatus } from './onboard.mjs';

export async function handleAgents(action, input, context) {
  const { reloadAgentsAndAllocation, agentCapabilities, detectBinaryVersion, adapters, matchCatalogManifest, isBuiltInNativeManifest, isManifestVerified, hasDisabledManifest, makeError, signInStarted, clock, SIGN_IN_DEBOUNCE_MS, openSignInTerminal, startOnboardingRun, listActiveOnboardingLocks, onboardingRuns, refresh } = context;
  switch (action) {
      case 'agents.list': {
        reloadAgentsAndAllocation();
        const agents = await Promise.all(context.agentRegistry.listPublic().map(async (agent) => {
          const caps = agentCapabilities(agent);
          const isBuiltIn = agent.source === 'builtin';
          const discovered = context.discoveredProviders.find((provider) => provider.id === agent.providerId);
          // Provider discovery does not cover every built-in agent (Grok), so those are looked up directly.
          const live = isBuiltIn && discovered
            ? { installed: Boolean(discovered.installed), version: discovered.version ?? null }
            : await detectBinaryVersion(agent.binary, agent.providerId);
          // Ollama and LM Studio run through Codex: having Codex does not mean the local model app is there.
          if (live.installed && agent.requires) live.installed = (await detectBinaryVersion(agent.requires, agent.requires)).installed;
          const version = live.version ?? agent.fingerprint?.version ?? null;
          const verified = isBuiltIn ? true : Boolean(agent.headless?.verified !== false);
          const changedSinceOnboarding = isBuiltIn
            ? false
            : Boolean(agent.headless?.verified === false || (agent.fingerprint?.version && live.version && live.version !== agent.fingerprint.version));
          const readOnlyEnforcement = isBuiltIn
            ? 'verified'
            : (agent.readOnlyEnforcement ?? (agent.headless && Object.hasOwn(agent.headless.access, 'workspace-write') ? 'verified' : null));
          return {
            ...agent,
            ...caps,
            canWrite: caps.workspaceWrite,
            installed: live.installed,
            verified,
            version,
            changedSinceOnboarding,
            rulesDelivery: agent.rulesDelivery ?? 'native',
            readOnlyEnforcement,
          };
        }));
        return { agents };
      }
      case 'agents.catalog': {
        reloadAgentsAndAllocation();
        const { entries, invalid } = await loadAgentCatalog();
        const results = await Promise.all(entries.map(async (entry) => {
          const detection = await detectBinaryVersion(entry.binary, entry.providerId);
          const resolver = adapters?.resolveProviderCommand ?? resolveProviderCommand;
          const launcher = adapters?.launch ?? launch;
          const resolved = detection.installed
            ? resolver(entry.providerId, { binaryFor: () => entry.binary })
            : { command: null, prefixArgs: [] };
          const signInProbe = await probeAgentSignInStatus(entry, resolved, {
            launcher,
            timeoutMs: adapters?.signInStatusTimeoutMs ?? 4_000,
          });
          const existing = matchCatalogManifest(entry, context.agentRegistry);
          const builtIn = isBuiltInNativeManifest(existing);
          const verified = isManifestVerified(existing);
          const disabled = !verified && hasDisabledManifest(entry);
          let state;
          if (!detection.installed) {
            state = disabled ? 'disabled' : 'not_installed';
          } else if (disabled) {
            state = 'disabled';
          } else if (builtIn) {
            if (signInProbe.signInState === 'signed_in') state = 'ready';
            else if (signInProbe.signInState === 'sign_in_needed') state = 'needs_signin';
            else state = 'installed';
          } else if (verified) {
            if (signInProbe.signInState === 'sign_in_needed') state = 'needs_signin';
            else state = 'ready';
          } else {
            state = 'installed_unverified';
          }
          const alreadyAdded = state === 'ready';
          const changedSinceOnboarding = Boolean(
            existing && !builtIn && existing.source !== 'builtin' && (
              existing.headless?.verified === false
              || (existing.fingerprint?.version && detection.version && detection.version !== existing.fingerprint.version)
            ),
          );
          const readOnlyEnforcement = builtIn
            ? 'verified'
            : (existing?.readOnlyEnforcement ?? (existing?.headless && Object.hasOwn(existing.headless.access, 'workspace-write') ? 'verified' : null));
          const installCommand = typeof entry.install?.[process.platform] === 'string' && entry.install[process.platform].trim()
            ? entry.install[process.platform].trim()
            : null;
          const prerequisiteMet = isPrerequisiteAvailable(entry);
          const effectiveAutoInstall = Boolean(entry.autoInstall && installCommand && prerequisiteMet);
          return {
            id: entry.id,
            agentId: existing?.id ?? entry.id,
            label: entry.label,
            vendor: entry.vendor,
            binary: entry.binary,
            providerId: entry.providerId,
            planNote: entry.planNote,
            docsUrl: entry.docsUrl ?? null,
            installCommand,
            prerequisite: entry.prerequisite ?? null,
            prerequisiteMet,
            autoInstall: effectiveAutoInstall,
            personalAccounts: entry.personalAccounts,
            defaults: entry.defaults,
            caveats: entry.caveats,
            status: entry.status,
            shipped: entry.shipped,
            builtIn,
            installed: detection.installed,
            version: detection.version,
            signInState: signInProbe.signInState,
            signInCommand: signInProbe.signInCommand,
            state,
            alreadyAdded,
            verified,
            changedSinceOnboarding,
            readOnlyEnforcement,
          };
        }));
        return { entries: results, invalid };
      }
      case 'agents.signIn': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        const { entries } = await loadAgentCatalog();
        const catalogEntry = entries.find((item) => item.id === id || item.providerId === id || item.binary === id);
        const manifest = context.agentRegistry.byId.get(id) ?? context.agentRegistry.byProviderId.get(id);
        const binary = catalogEntry?.binary || manifest?.binary;
        if (!binary || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary)) {
          throw makeError(404, 'Agent was not found');
        }
        const loginArgs = Array.isArray(catalogEntry?.signIn?.login) && catalogEntry.signIn.login.length
          ? catalogEntry.signIn.login
          : [];
        // The login arguments are typed into a terminal as one command line, so they must be plain
        // words: no separators, quotes, redirects or line breaks that a shell could act on.
        if (loginArgs.length > 6 || loginArgs.some((arg) => typeof arg !== 'string' || !/^[A-Za-z0-9._:=/-]{1,64}$/.test(arg))) {
          throw makeError(400, 'This agent declares sign-in arguments Jackalope will not run.');
        }
        const lastSignIn = signInStarted.get(id);
        if (lastSignIn && clock() - lastSignIn < SIGN_IN_DEBOUNCE_MS) {
          return { ok: true, id, mode: 'already-started', commandText: null, terminalId: null };
        }
        signInStarted.set(id, clock());
        const providerId = catalogEntry?.providerId || manifest?.providerId || id;
        // Claude Code and Codex use their documented browser sign-in commands;
        // Antigravity (agy) and terminal-session agents open a visible terminal pane.
        if (loginArgs.length > 0) {
          const resolver = adapters?.resolveProviderCommand ?? resolveProviderCommand;
          const launcher = adapters?.launch ?? launch;
          const resolved = resolver(providerId, { binaryFor: () => binary });
          const commandText = `${binary} ${loginArgs.join(' ')}`;
          if (resolved?.command) {
            void launcher(resolved.command, [...(resolved.prefixArgs ?? []), ...loginArgs], {
              timeout: 30 * 60 * 1000,
            }).catch(() => {});
            return { ok: true, id, mode: 'browser', commandText, terminalId: null };
          }
        }
        const terminalCommand = (id === 'agy' || binary === 'agy') ? 'agy login' : (loginArgs.length ? `${binary} ${loginArgs.join(' ')}` : binary);
        if (typeof openSignInTerminal !== 'function') {
          throw makeError(501, 'Sign-in terminal is unavailable');
        }
        const terminal = await openSignInTerminal({ commandText: terminalCommand, submit: true });
        return { ok: true, id, mode: 'terminal', commandText: terminalCommand, terminalId: terminal?.id ?? null };
      }
      case 'agents.add.start': {
        if (input?.consent !== true) {
          throw makeError(400, 'Explicit user consent is required before adding an agent');
        }
        const mode = ['full', 'install-only', 'connect-only'].includes(input?.mode) ? input.mode : 'full';
        const attachIfRunning = input?.attachIfRunning === true;
        const restartIfRunning = input?.restartIfRunning === true;
        let entry;
        if (typeof input.catalogId === 'string' && input.catalogId.trim()) {
          const { entries } = await loadAgentCatalog();
          entry = entries.find((item) => item.id === input.catalogId.trim());
          if (!entry) throw makeError(404, 'Catalog agent was not found');
        } else if (input.custom && typeof input.custom === 'object' && !Array.isArray(input.custom)) {
          const binary = typeof input.custom.binary === 'string' ? input.custom.binary.trim() : '';
          const providerId = typeof input.custom.providerId === 'string' ? input.custom.providerId.trim().toLowerCase() : '';
          const label = typeof input.custom.label === 'string' ? input.custom.label.trim() : '';
          const id = typeof input.custom.id === 'string' && input.custom.id.trim() ? input.custom.id.trim().toLowerCase() : providerId;
          if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(providerId) || !/^[a-zA-Z0-9._-]{1,64}$/.test(binary) || !label || label.length > 80) {
            throw makeError(400, 'Provide valid custom agent binary, providerId, and label');
          }
          entry = {
            id,
            providerId,
            binary,
            label,
            shipped: false,
            autoInstall: false,
            install: {},
            knownPaths: {},
            signIn: input.custom.signIn ?? null,
            recipe: input.custom.recipe ?? null,
            defaults: input.custom.defaults ?? { preset: 'everything', placement: 'secondary', subscriptionLabel: label, tier: 'paid' },
          };
        } else {
          throw makeError(400, 'Provide catalogId or custom agent details');
        }
        return startOnboardingRun({
          entry,
          preset: input.preset,
          placement: input.placement,
          force: input.force === true,
          mode,
          attachIfRunning,
          restartIfRunning,
        });
      }
      case 'agents.add.active': {
        const list = listActiveOnboardingLocks();
        return {
          active: list[0] ?? null,
          runs: list,
        };
      }
      case 'agents.add.reopenSignIn': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        if (run.state.status !== 'running') throw makeError(409, 'Onboarding run is not active');
        return { ok: Boolean(run.reopenSignIn?.()), runId: run.state.runId };
      }
      case 'agents.add.status': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        return { ...run.state, phases: structuredClone(run.state.phases) };
      }
      case 'agents.add.confirmSignedIn': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        if (run.state.status !== 'running') throw makeError(409, 'Onboarding run is not active');
        run.confirmSignedIn();
        return { ok: true, runId: run.state.runId };
      }
      case 'agents.add.cancel': {
        const run = onboardingRuns.get(input?.runId);
        if (!run) throw makeError(404, 'Onboarding run was not found');
        run.controller.abort();
        run.confirmSignedIn();
        await run.promise;
        return { ok: true, runId: run.state.runId, status: run.state.status };
      }
      case 'agents.change': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        if (input.preset === undefined && input.placement === undefined) {
          throw makeError(400, 'Provide preset or placement to update');
        }
        reloadAgentsAndAllocation();
        const agent = context.agentRegistry.byId.get(id) ?? context.agentRegistry.byProviderId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        const canWriteAgent = agentCapabilities(agent).workspaceWrite;
        try {
          updateAgentAllocation({
            id: agent.providerId,
            preset: input.preset,
            placement: input.placement,
            canWriteAgent,
            validateAfterWrite: adapters?.validateAllocationAfterWrite,
          });
        } catch (error) {
          throw makeError(400, error.message);
        }
        reloadAgentsAndAllocation();
        return { ok: true, id: agent.id, providerId: agent.providerId, routes: context.allocation.routes };
      }
      case 'agents.reverify': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        reloadAgentsAndAllocation();
        const agent = context.agentRegistry.byId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        if (agent.source === 'builtin') throw makeError(400, 'Built-in agents do not need reverification');
        const { entries } = await loadAgentCatalog();
        const catalogEntry = entries.find((item) => item.id === agent.id || item.providerId === agent.providerId);
        const entry = {
          id: agent.id,
          providerId: agent.providerId,
          binary: agent.binary,
          label: agent.label,
          shipped: false,
          autoInstall: false,
          install: {},
          knownPaths: catalogEntry?.knownPaths ?? {},
          signIn: catalogEntry?.signIn ?? null,
          recipe: {
            headless: agent.headless,
            ...(agent.quota ? { quota: agent.quota } : {}),
            ...(agent.models?.length ? { models: agent.models } : {}),
          },
          defaults: catalogEntry?.defaults ?? { preset: 'everything', placement: 'secondary', subscriptionLabel: agent.label, tier: 'paid' },
        };
        return startOnboardingRun({ entry, force: true });
      }
      case 'agents.disable': {
        const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) throw makeError(400, 'Agent id is required');
        reloadAgentsAndAllocation();
        const agent = context.agentRegistry.byId.get(id);
        if (!agent) throw makeError(404, 'Agent was not found');
        if (agent.source === 'builtin') throw makeError(400, 'Built-in agents cannot be disabled');
        const result = await disableAgent(agent.id, { validateAfterWrite: adapters?.validateAllocationAfterWrite });
        reloadAgentsAndAllocation();
        if (!context.closing) void refresh().catch(() => {});
        return { ok: true, id: result.id, providerId: result.providerId, disabledFile: result.disabledFile };
      }
  }
}
