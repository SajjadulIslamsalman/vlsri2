// A profile picture the user picks on this device (resized to 160 px and kept in localStorage, per
// account). It is never uploaded anywhere. If there is none, the sign-in photo (Google) or an initial is used.
const key = (uid: string) => `sri_avatar_${uid}`;

export function getAvatar(uid: string | undefined): string | null {
    if (!uid) return null;
    try { return localStorage.getItem(key(uid)); } catch { return null; }
}
export function setAvatar(uid: string, dataUrl: string | null): void {
    try { if (dataUrl) localStorage.setItem(key(uid), dataUrl); else localStorage.removeItem(key(uid)); } catch { /* storage full or blocked */ }
    window.dispatchEvent(new CustomEvent('sri:avatar'));
}

/** centre-crops to a square and downsizes: a phone photo becomes a ~10 KB JPEG */
export function fileToAvatar(file: File, size = 160): Promise<string> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            try {
                const c = document.createElement('canvas'); c.width = c.height = size;
                const ctx = c.getContext('2d'); if (!ctx) throw new Error('no canvas');
                const m = Math.min(img.width, img.height);
                ctx.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, size, size);
                resolve(c.toDataURL('image/jpeg', 0.82));
            } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); }
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')); };
        img.src = url;
    });
}
