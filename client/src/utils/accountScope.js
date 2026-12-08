import { DEFAULT_SETTINGS } from "./constants.js";

export function createAccountScopeGuard(initialScope) {
  let currentScope = initialScope;

  return {
    setCurrentScope(scope) {
      currentScope = scope;
    },
    isCurrent(scope) {
      return currentScope === scope;
    },
  };
}

export function getVisibleAccountData(data, scope) {
  if (data?.scope === scope) {
    return data;
  }

  return {
    scope,
    contacts: [],
    settings: { ...DEFAULT_SETTINGS },
    alerts: [],
  };
}
