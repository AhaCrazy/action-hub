/**
 * action-hub-core — project-centric Action availability.
 *
 * A project selects groups and can add individual Actions. An Action is
 * available when one of its groups is selected, or when it is explicitly
 * listed. A project without a stored profile defaults to the configured new
 * workspace group (none until the user creates and selects one).
 *
 * @module action-hub/availability
 */
import { defaultProjectProfile } from './store.js';
import { canonicalPath } from './scope.js';

export function findProjectProfile(projects, projectRoot) {
  if (!Array.isArray(projects) || typeof projectRoot !== 'string' || projectRoot === '') return null;
  const key = canonicalPath(projectRoot);
  if (key === '') return null;
  return projects.find((project) => canonicalPath(project.path) === key) ?? null;
}

export function profileFor(projects, projectRoot, defaultGroup = '') {
  return findProjectProfile(projects, projectRoot)
    ?? defaultProjectProfile(typeof projectRoot === 'string' ? projectRoot : '', '', defaultGroup);
}

export * from './selection.js';
