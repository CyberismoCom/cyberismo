// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Workspace } from '@cyberismo/data-handler';
import type { ProjectModuleInfo } from '@cyberismo/model';

// Never carries the module's source location.
interface ProjectModule extends ProjectModuleInfo {
  cardKeyPrefix: string;
}

interface ProjectInfo {
  name: string;
  cardKeyPrefix: string;
  description: string;
  category: string;
  modules: ProjectModule[];
  gitRemoteUrl: string | null;
}

interface HubModuleInfo {
  name: string;
  displayName?: string;
  location: string;
  imported: boolean;
}

interface HubInfo {
  location: string;
  displayName?: string;
  description?: string;
  modules: HubModuleInfo[];
}

async function toModuleInfo(
  ws: Workspace,
  row: ProjectModuleInfo,
): Promise<ProjectModule> {
  try {
    const data = await ws.modules.show(row.name);
    return {
      ...row,
      name: data.name || row.name,
      cardKeyPrefix: data.cardKeyPrefix || row.name,
    };
  } catch {
    return { ...row, cardKeyPrefix: row.name };
  }
}

export async function getProject(ws: Workspace): Promise<ProjectInfo> {
  return ws.consistent(async () => {
    const project = await ws.settings.info();
    const modules = await ws.modules.inventory();
    const moduleDetails = await Promise.all(
      modules.map((row) => toModuleInfo(ws, row)),
    );

    const gitRemoteUrl = (await ws.settings.gitRemoteUrl()) ?? null;

    return {
      name: project.name,
      cardKeyPrefix: project.prefix,
      description: project.description ?? '',
      category: project.category ?? '',
      modules: moduleDetails,
      gitRemoteUrl,
    };
  });
}

export async function getHubs(ws: Workspace): Promise<HubInfo[]> {
  const hubs = await ws.modules.hubDetails();
  const importedModules = new Set(
    (await ws.modules.list()).map((mod) => mod.name),
  );
  return hubs.map((hub) => ({
    location: hub.location,
    displayName: hub.displayName,
    description: hub.description,
    modules: hub.modules.map((mod) => ({
      name: mod.name,
      displayName: mod.displayName,
      location: mod.location,
      imported: importedModules.has(mod.name),
    })),
  }));
}
