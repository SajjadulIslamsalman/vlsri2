// A 20-line observable: enough state management for a handful of panels.
export interface Store<T> {
    get(): T;
    set(next: T | ((prev: T) => T)): void;
    subscribe(fn: (v: T) => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
    let value = initial;
    const subs = new Set<(v: T) => void>();
    return {
        get: () => value,
        set(next) {
            value = typeof next === 'function' ? (next as (p: T) => T)(value) : next;
            for (const fn of [...subs]) fn(value);
        },
        subscribe(fn) {
            subs.add(fn);
            return () => subs.delete(fn);
        },
    };
}

/** A store mirrored to localStorage (every access guarded: storage can be disabled or full). */
export function persisted<T>(key: string, initial: T, sanitize: (raw: unknown) => T = (r) => r as T): Store<T> {
    let start = initial;
    try {
        const raw = localStorage.getItem(key);
        if (raw != null) start = sanitize(JSON.parse(raw));
    } catch { /* corrupt or unavailable: start from the default */ }
    const s = createStore<T>(start);
    s.subscribe((v) => {
        try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* quota or disabled */ }
    });
    return s;
}
