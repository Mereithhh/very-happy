/**
 * A first install adopting an uncontrolled tab is not an update. Subsequent
 * claims must respect the same draft and visibility policy as version checks.
 * Only a real navigation consumes the one-shot guard.
 */
export interface SwUpdateReloadDeps {
  container: Pick<ServiceWorkerContainer, 'addEventListener'> | undefined;
  /** `navigator.serviceWorker.controller` when the page started. */
  controlledAtBoot: boolean;
  defer: () => boolean;
  onDeferred: () => void;
  reload: () => void;
}

export function installSwUpdateReload(deps: SwUpdateReloadDeps): void {
  let reloading = false;
  deps.container?.addEventListener('controllerchange', () => {
    if (!deps.controlledAtBoot || reloading) return;
    if (deps.defer()) {
      deps.onDeferred();
      return;
    }
    reloading = true;
    deps.reload();
  });
}
