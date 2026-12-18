import { supabase, isSupabaseConfigured } from './supabase';

type SyncListener = () => void | Promise<void>;

const listeners = new Set<SyncListener>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let realtimeChannel: any = null;
let broadcastChannel: BroadcastChannel | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncing = false;
let pendingSync = false;
let pendingForce = false;
let lastSyncTimestamp = 0;

const DEFAULT_POLL_INTERVAL_MS = 45000;
const DEBOUNCE_DELAY_MS = 600;
const MIN_SYNC_INTERVAL_MS = 2500;

const scheduleSyncRun = (delayMs: number, force: boolean) => {
  if (force) pendingForce = true;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  debounceTimer = setTimeout(async () => {
    debounceTimer = null;
    if (isSyncing) {
      pendingSync = true;
      return;
    }
    const runForce = pendingForce;
    pendingForce = false;
    pendingSync = false;

    const elapsed = Date.now() - lastSyncTimestamp;
    if (!runForce && elapsed < MIN_SYNC_INTERVAL_MS) {
      pendingSync = true;
      scheduleSyncRun(MIN_SYNC_INTERVAL_MS - elapsed, false);
      return;
    }

    isSyncing = true;
    lastSyncTimestamp = Date.now();
    try {
      const callbacks = Array.from(listeners);
      await Promise.all(callbacks.map(cb => {
        try {
          const res = cb();
          return res instanceof Promise ? res.catch(err => console.warn('Sync listener failed:', err)) : Promise.resolve();
        } catch (err) {
          console.warn('Sync listener threw:', err);
          return Promise.resolve();
        }
      }));
    } finally {
      isSyncing = false;
      if (pendingSync && listeners.size > 0) {
        const nextForce = pendingForce;
        pendingSync = false;
        scheduleSyncRun(DEBOUNCE_DELAY_MS, nextForce);
      }
    }
  }, delayMs);
};

const notifyListeners = (force = false) => {
  if (listeners.size === 0) return;
  const elapsed = Date.now() - lastSyncTimestamp;
  if (!force && elapsed < MIN_SYNC_INTERVAL_MS) {
    pendingSync = true;
    if (!debounceTimer && !isSyncing) {
      scheduleSyncRun(MIN_SYNC_INTERVAL_MS - elapsed, false);
    }
    return;
  }
  if (isSyncing) {
    pendingSync = true;
    if (force) pendingForce = true;
    return;
  }
  scheduleSyncRun(DEBOUNCE_DELAY_MS, force);
};

export const notifyDataChanged = (table?: string) => {
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({ type: 'DATA_CHANGED', table, timestamp: Date.now() });
    } catch {
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pos:data-change', { detail: { table, timestamp: Date.now() } }));
  }

  notifyListeners(true);
};

const setupRealtimeChannel = () => {
  if (!isSupabaseConfigured || !supabase || realtimeChannel) return;

  try {
    realtimeChannel = supabase
      .channel('pos_realtime_sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public' },
        () => {
          notifyListeners();
        }
      )
      .subscribe((status: string) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Supabase realtime channel issue:', status);
        }
      });
  } catch (err) {
    console.warn('Failed to initialize Supabase realtime channel:', err);
  }
};

const teardownRealtimeChannel = () => {
  if (realtimeChannel && supabase) {
    try {
      supabase.removeChannel(realtimeChannel);
    } catch {
    }
    realtimeChannel = null;
  }
};

const handleVisibilityOrFocus = () => {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    notifyListeners();
  }
};

const handleOnline = () => {
  notifyListeners(true);
};

const handleCustomDataChange = () => {
  notifyListeners(true);
};

const startSyncEngine = () => {
  if (typeof window === 'undefined') return;

  if (typeof BroadcastChannel !== 'undefined' && !broadcastChannel) {
    try {
      broadcastChannel = new BroadcastChannel('pos_data_sync_channel');
      broadcastChannel.onmessage = (event) => {
        if (event.data && event.data.type === 'DATA_CHANGED') {
          notifyListeners(true);
        }
      };
    } catch {
      broadcastChannel = null;
    }
  }

  setupRealtimeChannel();

  if (!pollTimer) {
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return;
      }
      notifyListeners();
    }, DEFAULT_POLL_INTERVAL_MS);
  }

  window.addEventListener('visibilitychange', handleVisibilityOrFocus);
  window.addEventListener('focus', handleVisibilityOrFocus);
  window.addEventListener('online', handleOnline);
  window.addEventListener('pos:data-change', handleCustomDataChange);
};

const stopSyncEngine = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  pendingSync = false;
  pendingForce = false;

  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  teardownRealtimeChannel();

  if (broadcastChannel) {
    try {
      broadcastChannel.close();
    } catch {
    }
    broadcastChannel = null;
  }

  if (typeof window !== 'undefined') {
    window.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    window.removeEventListener('focus', handleVisibilityOrFocus);
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('pos:data-change', handleCustomDataChange);
  }
};

export const subscribeToDataChanges = (listener: SyncListener): (() => void) => {
  listeners.add(listener);

  if (listeners.size === 1) {
    startSyncEngine();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopSyncEngine();
    }
  };
};

export const triggerSync = () => {
  notifyListeners(true);
};
