import { randomUUID } from 'node:crypto';
import { constants, existsSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, lstatSync, cpSync, copyFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { normalizeSkillAgent } from './skill-detect.mjs';
import { isKnownTask } from './workflows.mjs';

// lstat sees a link even when its target is missing; existsSync follows it and reports nothing there.
const isLink = (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink());

export async function handleSkills(action, input, context) {
  const { markdownFiles, rolesFolder, readMarkdown, localSkillsFolder, state, oneLine, text, slug, saveMarkdown, mutate, roleTarget, CATALOG, makeError, stateDirectory, clock, skillDetails, skillLibrary, validateSkill, copySkill, timestamp, root } = context;
  switch (action) {
      case 'roles.list': {
        const roles = markdownFiles(rolesFolder).map((id) => {
          const { name, description, body } = readMarkdown(rolesFolder, id);
          return { id: id.slice(0, -3), name, description, instructions: body };
        });
        return { roles, folder: rolesFolder, skillsFolder: localSkillsFolder, assignments: state().roleAssignments ?? {} };
      }
      case 'roles.save': {
        const name = oneLine(input.name, 'Role name', 100);
        const description = oneLine(input.description, 'Description', 240);
        const instructions = text(input.instructions, 'Instructions', 12000);
        const id = slug(name);
        saveMarkdown(rolesFolder, id + '.md', { name, description, agents: [] }, instructions);
        return { id };
      }
      case 'roles.delete': {
        const id = text(input.roleId, 'Role ID', 120);
        readMarkdown(rolesFolder, id + '.md');
        rmSync(join(rolesFolder, id + '.md'));
        return mutate((current) => {
          for (const [key, roleId] of Object.entries(current.roleAssignments ?? {})) {
            if (roleId === id) delete current.roleAssignments[key];
          }
          return { id };
        });
      }
      case 'roles.assign': {
        const key = roleTarget(input);
        const roleId = input.roleId === null ? null : text(input.roleId, 'Role ID', 120);
        if (roleId !== null) readMarkdown(rolesFolder, roleId + '.md');
        return mutate((current) => {
          const assignments = current.roleAssignments ??= {};
          if (roleId === null) delete assignments[key];
          else assignments[key] = roleId;
          return { roleId };
        });
      }
      case 'skills.catalog': {
        const catalog = CATALOG.find((entry) => entry.id === input.id);
        if (!catalog) throw makeError(400, 'Unknown catalog');
        const file = join(stateDirectory, `skills-catalog-${catalog.id}.json`);
        let cache; try { cache = JSON.parse(readFileSync(file, 'utf8')); } catch {}
        if (cache?.skills && clock() - cache.updatedAt < 86400000) return cache.skills;
        try {
          const contents = async (path) => {
            const response = await fetch(`https://api.github.com/repos/${catalog.repo}/contents/${path}`, { headers: { 'User-Agent': 'JACKALOPE', Accept: 'application/vnd.github+json' } });
            if (!response.ok) throw new Error('GitHub request failed');
            return response.json();
          };
          let path = catalog.path, entries;
          if (path === 'auto') {
            const rootEntries = await contents('');
            if (rootEntries.some((entry) => entry.type === 'dir' && entry.name === 'skills')) { path = 'skills'; entries = await contents(path); }
            else { path = ''; const folders = rootEntries.filter((entry) => entry.type === 'dir'); const checked = await Promise.all(folders.map(async (entry) => ({ entry, files: await contents(encodeURIComponent(entry.name)) }))); entries = checked.filter(({ files }) => files.some((file) => file.type === 'file' && file.name === 'SKILL.md')).map(({ entry }) => entry); }
          } else entries = await contents(path);
          const skills = entries.filter((entry) => entry.type === 'dir').map((entry) => ({ name: entry.name, source: catalog.id }));
          cache = { updatedAt: clock(), path, skills, details: cache?.path === path ? cache.details : undefined };
          writeFileSync(file, JSON.stringify(cache), 'utf8'); return skills;
        } catch { if (cache?.skills) return cache.skills; throw makeError(503, 'Catalog unavailable (offline or rate limited)'); }
      }
      case 'skills.catalogDescribe': {
        const catalog = CATALOG.find((entry) => entry.id === input.id);
        if (!catalog) throw makeError(400, 'Unknown catalog');
        const file = join(stateDirectory, `skills-catalog-${catalog.id}.json`);
        const cache = JSON.parse(readFileSync(file, 'utf8'));
        if (!cache.skills.some((entry) => entry.name === input.name)) throw makeError(404, 'Skill not found');
        cache.details ||= {};
        if (Object.hasOwn(cache.details, input.name)) return cache.details[input.name];
        const path = [cache.path, input.name, 'SKILL.md'].filter(Boolean).map(encodeURIComponent).join('/').replace(/%2F/gi, '/');
        const response = await fetch(`https://raw.githubusercontent.com/${catalog.repo}/HEAD/${path}`);
        if (!response.ok) throw makeError(503, 'Description unavailable');
        const details = skillDetails(await response.text(), `https://github.com/${catalog.repo}/blob/HEAD/${path}`);
        Object.defineProperty(cache.details, input.name, { value: details, enumerable: true });
        writeFileSync(file, JSON.stringify(cache), 'utf8');
        return details;
      }
      case 'skills.library': {
        const { detected, skills } = skillLibrary(input);
        return { detected, skills };
      }
      case 'skills.describe': {
        const { skills } = skillLibrary(input);
        const skill = skills.find((entry) => entry.source === input.path);
        if (!skill) throw makeError(404, 'Skill not found');
        const source = lstatSync(skill.source);
        const file = source.isDirectory() ? join(skill.source, 'SKILL.md') : skill.source;
        const entry = lstatSync(file, { throwIfNoEntry: false });
        if (!entry?.isFile() || entry.isSymbolicLink() || (source.isFile() && extname(file).toLowerCase() !== '.md')) return { description: '' };
        return skillDetails(readFileSync(file, 'utf8'));
      }
      case 'skills.libraryImport': {
        const { skills } = skillLibrary(input);
        if (!Array.isArray(input.paths) || !input.paths.length || input.paths.some((path) => typeof path !== 'string' || !isAbsolute(path))) throw makeError(400, 'Choose skill files');
        const folder = join(stateDirectory, 'skills');
        const files = input.paths.map((path) => {
          const entry = lstatSync(path, { throwIfNoEntry: false });
          if (!entry?.isFile() || entry.isSymbolicLink()) throw makeError(400, 'Choose valid skill files');
          const filename = basename(path), extension = extname(filename);
          if (filename.startsWith('.') || !filename || filename === extension) throw makeError(400, 'Choose valid skill files');
          return { path, name: extension ? filename.slice(0, -extension.length) : filename, target: join(folder, filename) };
        });
        const names = files.map(({ name }) => name.toLowerCase());
        if (new Set(names).size !== names.length || names.some((name) => skills.some((skill) => skill.name.toLowerCase() === name)) || files.some(({ target }) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        mkdirSync(folder, { recursive: true });
        for (const file of files) copyFileSync(file.path, file.target, constants.COPYFILE_EXCL);
        return { names: files.map(({ name }) => name) };
      }
      case 'skills.libraryExport': {
        const { skills } = skillLibrary(input);
        if (!Array.isArray(input.names) || !input.names.length || new Set(input.names).size !== input.names.length) throw makeError(400, 'Choose installed skills');
        const selected = input.names.map((name) => skills.find((skill) => skill.name === name && skill.installed.length));
        if (selected.some((skill) => !skill)) throw makeError(400, 'Choose installed skills');
        const destination = input.destination;
        if (typeof destination !== 'string' || !isAbsolute(destination) || !lstatSync(destination, { throwIfNoEntry: false })?.isDirectory()) throw makeError(400, 'Choose an existing destination folder');
        const targets = selected.map((skill) => join(destination, basename(skill.source)));
        if (selected.some((skill) => lstatSync(skill.source).isDirectory() && (resolve(destination) === resolve(skill.source) || resolve(destination).startsWith(resolve(skill.source) + sep)))) throw makeError(400, 'Destination cannot be inside a skill');
        if (new Set(targets).size !== targets.length || targets.some((target) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        for (const skill of selected) validateSkill(skill.source);
        for (let i = 0; i < selected.length; i++) {
          const source = selected[i].source;
          if (lstatSync(source).isDirectory()) cpSync(source, targets[i], { recursive: true, errorOnExist: true, force: false });
          else copyFileSync(source, targets[i], constants.COPYFILE_EXCL);
        }
        return { exported: selected.length };
      }
      case 'skills.libraryInstall': {
        const { detected, skills, dirs } = skillLibrary(input);
        const skill = skills.find((entry) => entry.name === input.name);
        const normalizedAgents = Array.isArray(input.agents)
          ? [...new Set(input.agents.map(normalizeSkillAgent).filter(Boolean))]
          : [];
        if (!skill || !normalizedAgents.length || normalizedAgents.some((agent) => !detected.includes(agent) || skill.installed.includes(agent))) throw makeError(400, 'Choose eligible agents and an available skill');
        const targets = normalizedAgents.map((agent) => join(dirs(agent)[0], skill.name));
        if (targets.some((target) => lstatSync(target, { throwIfNoEntry: false }))) throw makeError(409, 'Skill destination already exists');
        for (const target of new Set(targets)) {
          mkdirSync(resolve(target, '..'), { recursive: true });
          copySkill(skill.source, target);
        }
        return { installed: true };
      }
      case 'skills.save':
      case 'skills.create':
        return mutate((current) => {
          if (!isKnownTask(input.task, context.allocation)) throw makeError(400, 'Unknown skill task');
          const skill = input.id ? current.skills.find((item) => item.id === input.id) : null;
          if (input.id && !skill) throw makeError(404, 'Skill not found');
          const agents = input.agents ?? [];
          if (!Array.isArray(agents) || agents.some((agent) => typeof agent !== 'string' || !context.providers.some((provider) => provider.mode === 'cli' && provider.id === agent))) {
            throw makeError(400, 'Choose available CLI agents.');
          }
          const next = { id: skill?.id ?? randomUUID(), name: text(input.name, 'Skill name', 100),
            summary: typeof input.summary === 'string' ? input.summary.trim().slice(0, 160) : '',
            text: text(input.text, 'Skill', 8000), task: input.task, agents: [...new Set(agents)],
            status: 'draft', source: skill?.source ?? 'local', path: skill?.path ?? null,
            createdAt: skill?.createdAt ?? timestamp(), updatedAt: timestamp(), installedAt: skill?.installedAt ?? null };
          if (input.local && !skill) {
            next.summary = oneLine(input.summary, 'Description', 160);
            const folder = join(localSkillsFolder, slug(next.name));
            mkdirSync(localSkillsFolder, { recursive: true });
            try { mkdirSync(folder); } catch (error) {
              if (error.code === 'EEXIST') throw makeError(409, 'A local skill with that name already exists');
              throw error;
            }
            saveMarkdown(folder, 'SKILL.md', { name: next.name, description: next.summary, agents: next.agents }, next.text);
          }
          if (skill) Object.assign(skill, next);
          else current.skills.push(next);
          return skill ?? next;
        });
      case 'skills.duplicate':
        return mutate((current) => {
          const source = current.skills.find((skill) => skill.id === input.id);
          if (!source) throw makeError(404, 'Skill not found');
          const skill = { ...source, id: randomUUID(), name: `${source.name} copy`.slice(0, 100),
            status: 'draft', source: 'local', path: null, createdAt: timestamp(), updatedAt: timestamp(), installedAt: null };
          current.skills.push(skill);
          return skill;
        });
      case 'skills.delete':
        return mutate((current) => {
          const index = current.skills.findIndex((skill) => skill.id === input.id);
          if (index < 0) throw makeError(404, 'Skill not found');
          if (current.skills[index].status !== 'draft') throw makeError(409, 'Uninstall the skill first');
          return current.skills.splice(index, 1)[0];
        });
      case 'skills.install':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          const slug = skill.path ? skill.path.split('/')[2] : skill.name.toLowerCase()
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
          if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw makeError(400, 'Skill needs a name usable as a folder');
          const parent = join(root, '.agents', 'skills');
          for (const directory of [join(root, '.agents'), parent]) {
            if (isLink(directory)) throw makeError(403, 'Linked skill directories are not supported');
            mkdirSync(directory, { recursive: true });
          }
          const directory = join(parent, slug);
          if (isLink(directory)) throw makeError(403, 'Linked skill directories are not supported');
          mkdirSync(directory, { recursive: true });
          const file = join(directory, 'SKILL.md');
          if (isLink(file) || (existsSync(file) && !skill.path)) throw makeError(409, 'A skill already exists in that folder');
          const header = ['---', `name: ${JSON.stringify(skill.name)}`, `description: ${JSON.stringify(skill.summary || skill.name)}`,
            `agents: ${JSON.stringify(skill.agents ?? [])}`, `task: ${JSON.stringify(skill.task)}`, '---', ''].join('\n');
          writeFileSync(file, header + skill.text + '\n', 'utf8');
          Object.assign(skill, { status: 'installed', path: `.agents/skills/${slug}/SKILL.md`,
            source: skill.source ?? 'local', installedAt: timestamp(), updatedAt: timestamp() });
          return skill;
        });
      case 'skills.uninstall':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          if (skill.path) {
            const match = /^\.agents\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/SKILL\.md$/.exec(skill.path);
            if (!match) throw makeError(403, 'Skill path is outside the skill directory');
            const parent = join(root, '.agents', 'skills');
            const directory = join(parent, match[1]);
            for (const item of [join(root, '.agents'), parent, directory]) {
              if (existsSync(item) && lstatSync(item).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
            }
            rmSync(directory, { recursive: true, force: true });
          }
          Object.assign(skill, { status: 'draft', path: null, installedAt: null, updatedAt: timestamp() });
          return skill;
        });
      case 'skills.import':
        return mutate((current) => {
          const directory = join(root, '.agents', 'skills');
          if (!existsSync(directory)) return [];
          if (lstatSync(join(root, '.agents')).isSymbolicLink() || lstatSync(directory).isSymbolicLink()) throw makeError(403, 'Linked skill directories are not supported');
          const imported = [];
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) continue;
            const relativePath = `.agents/skills/${entry.name}/SKILL.md`;
            const file = join(directory, entry.name, 'SKILL.md');
            if (!existsSync(file) || !lstatSync(file).isFile() || current.skills.some((skill) => skill.path === relativePath)) continue;
            const content = readFileSync(file, 'utf8');
            const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
            if (!match) continue;
            const values = {};
            for (const line of match[1].split(/\r?\n/)) {
              const field = /^(name|description|agents|task):\s*(.+)$/.exec(line);
              if (field) { try { values[field[1]] = JSON.parse(field[2]); } catch { values[field[1]] = field[2]; } }
            }
            if (typeof values.name !== 'string' || !values.name.trim() || values.name.length > 100 ||
                !isKnownTask(values.task, context.allocation) || !match[2].trim() || match[2].trim().length > 8000) continue;
            const skill = { id: randomUUID(), name: values.name, summary: String(values.description ?? '').slice(0, 160),
              task: values.task, text: match[2].trim(), agents: Array.isArray(values.agents) ? values.agents.filter((value) => typeof value === 'string') : [],
              status: 'installed', source: 'project-file', path: relativePath, createdAt: timestamp(), updatedAt: timestamp(), installedAt: timestamp() };
            current.skills.push(skill);
            imported.push(skill);
          }
          return imported;
        });
      case 'skills.vet':
        return mutate((current) => {
          const skill = current.skills.find((item) => item.id === input.id);
          if (!skill) throw makeError(404, 'Skill not found');
          skill.status = 'vetted';
          skill.vettedAt = timestamp();
          return skill;
        });
  }
}
