/** Estado de las actualizaciones, compartido entre la barra inferior, el engranaje y Ajustes. */
import type { UpdateInfo } from "./desktop";

export interface UpdateState {
  /** Versión instalada ("" hasta saberla). */
  current: string;
  /** Instalada desde Microsoft Store: la actualiza la tienda, no la app. */
  store: boolean;
  checking: boolean;
  /** Versión nueva disponible, o null si ya está al día. */
  info: UpdateInfo | null;
  /** Última revisión que terminó bien (ms). */
  checkedAt: number;
  error: string;
  /** Descargando el instalador. */
  downloading: boolean;
  /** Dónde quedó el instalador descargado. */
  downloaded: string;
}

type Listener = (s: UpdateState) => void;

class UpdateStore {
  private value: UpdateState = { current: "", store: false, checking: false, info: null, checkedAt: 0, error: "", downloading: false, downloaded: "" };
  private listeners = new Set<Listener>();

  get(): UpdateState {
    return this.value;
  }

  set(patch: Partial<UpdateState>): void {
    this.value = { ...this.value, ...patch };
    this.listeners.forEach((l) => l(this.value));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export const updates = new UpdateStore();

/** Nombre seguro para guardar el instalador en Descargas. */
export function installerName(url: string): string | null {
  const m = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.+-]+\/([\w.+-]+\.(dmg|exe|msi|AppImage|deb))$/i.exec(url);
  return m ? m[1] : null;
}
