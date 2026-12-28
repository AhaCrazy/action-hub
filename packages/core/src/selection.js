// Shared by the host adapters and the browser's live scope preview.
export function expandGroupIds(groups, selectedIds) {
  const selected = Array.isArray(selectedIds) ? selectedIds : [];
  const byId = new Map((Array.isArray(groups) ? groups : []).map((group) => [group.id, group]));
  const seen = new Set();
  const visit = (id) => {
    if (typeof id !== 'string' || id === '' || seen.has(id)) return;
    seen.add(id);
    const group = byId.get(id);
    for (const child of group?.includes ?? []) visit(child);
  };
  for (const id of selected) visit(id);
  return seen;
}

export function selectedGroupIds(profile, groups = []) {
  const selected = new Set(Array.isArray(profile?.groups) ? profile.groups : []);
  for (const group of Array.isArray(groups) ? groups : []) {
    if (group !== null && group.global === true && typeof group.id === 'string') selected.add(group.id);
  }
  return expandGroupIds(groups, [...selected]);
}

/** Groups granted directly by the project; their subtree overrides exclusions. */
export function directGroupIds(profile, groups = []) {
  return expandGroupIds(groups, Array.isArray(profile?.groups) ? profile.groups : []);
}

/** Groups removed from the inherited grant set for this project. */
export function blockedGroupIds(profile, groups = []) {
  const blocked = expandGroupIds(groups, Array.isArray(profile?.excludeGroups) ? profile.excludeGroups : []);
  const direct = directGroupIds(profile, groups);
  for (const id of direct) blocked.delete(id);
  return blocked;
}

export function actionAvailable(action, profile, groups = []) {
  if (action === null || typeof action !== 'object') return false;
  const excludedActions = Array.isArray(profile?.excludeActions) ? profile.excludeActions : [];
  if (Array.isArray(profile?.actions) && profile.actions.includes(action.name)) return true;
  if (excludedActions.includes(action.name)) return false;
  if (action.builtin === true) return true;
  const selected = selectedGroupIds(profile, groups);
  const blocked = blockedGroupIds(profile, groups);
  return Array.isArray(action.groups) && action.groups.some((id) => selected.has(id) && !blocked.has(id));
}

export function availableActions(actions, profile, groups = []) {
  return actions.filter((action) => actionAvailable(action, profile, groups));
}
