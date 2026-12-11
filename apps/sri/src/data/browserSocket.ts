/**
 * Gives the browser WebSocket the small `.on(event, fn)` surface that server/binanceStream.ts was written against
 * (it was built for the Node `ws` package), so the very same stream code can run on the phone.
 */
export interface SocketLike {
  on(ev: string, fn: (...a: any[]) => void): unknown;
  close(): void;
}

export class BrowserSocket implements SocketLike {
  private ws: WebSocket;
  private handlers: Record<string, Array<(...a: any[]) => void>> = {};

  constructor(url: string, Ctor: typeof WebSocket = WebSocket) {
    this.ws = new Ctor(url);
    this.ws.onopen = () => this.emit("open");
    this.ws.onmessage = (e: MessageEvent) => this.emit("message", typeof e.data === "string" ? e.data : String(e.data));
    this.ws.onerror = (e: Event) => this.emit("error", e);
    this.ws.onclose = () => this.emit("close");
  }

  on(ev: string, fn: (...a: any[]) => void): this {
    (this.handlers[ev] ??= []).push(fn);
    return this;
  }

  private emit(ev: string, ...a: any[]): void {
    for (const f of this.handlers[ev] ?? []) {
      try { f(...a); } catch { /* a throwing listener must not break the socket */ }
    }
  }

  close(): void {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}
