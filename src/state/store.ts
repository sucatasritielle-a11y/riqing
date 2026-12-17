import { useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();

export function notifyChange(): void {
  version++;
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function getVersion(): number {
  return version;
}

export function useDbVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

let revision = 0;

export function bumpRevision(): number {
  revision++;
  return revision;
}

export function getRevision(): number {
  return revision;
}
